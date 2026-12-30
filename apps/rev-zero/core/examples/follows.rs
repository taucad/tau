//! Compares the checker of whether a mesh follows its formula with the one that is proved: the same questions, answered here and
//! by Lean.
//!
//! `cargo run --release --example follows` cuts space round small made-up models, looks for what shows that the mesh follows the
//! formula, spoils some of it, and fails when an answer differs from `specs/geometry/corpus/follows.expected`, which
//! `PromisesOracle.lean` gave. With `--write` it writes the questions anew, after which
//! `node tools/formal/src/cli.ts update apps/rev-zero` has Lean answer them.

// The checker's own sources, as the app has them.
#[allow(dead_code)]
#[path = "../src/claims/bounds.rs"]
mod bounds;
#[allow(dead_code)]
#[path = "../src/claims/cells.rs"]
mod cells;
#[allow(dead_code)]
#[path = "../src/claims/form.rs"]
mod form;
#[allow(dead_code)]
#[path = "../src/claims/promise.rs"]
mod promise;
#[allow(dead_code)]
#[path = "../src/claims/slopes.rs"]
mod slopes;
#[allow(dead_code)]
#[path = "../src/claims/triangles.rs"]
mod triangles;

use std::fmt::Write as _;

use cells::{Cell, across, EVERYWHERE, Fault, Formula, Guide, Known, Leaf, Matching, Near, Open, PARTS, Pass, State, holds, normal, round, state};
use form::{Form, Id, Step};
use promise::Model;
use triangles::{Evidence, Mesh, P, Zone, dot, sub};

/// A millimetre in ticks.
const MM: i64 = 1 << 18;

/// Numbers that look like chance and are the same every time.
struct Chance(u64);

impl Chance {
    fn below(&mut self, most: u64) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        (z ^ (z >> 31)) % most
    }

    fn between(&mut self, low: i64, high: i64) -> i64 {
        low + self.below((high - low).max(0) as u64 + 1) as i64
    }

    fn point(&mut self, most: i64) -> P {
        [0; 3].map(|_| self.between(-most, most))
    }

    fn one_in(&mut self, times: u64) -> bool {
        self.below(times) == 0
    }

    fn within(&mut self, cell: &Cell) -> P {
        std::array::from_fn(|axis| self.between(cell.lo[axis], cell.hi[axis]))
    }
}

fn listed(numbers: impl IntoIterator<Item = i64>) -> String {
    let all: Vec<String> = numbers.into_iter().map(|n| n.to_string()).collect();
    if all.is_empty() { "-".to_owned() } else { all.join(",") }
}

/// A formula and its place in the trace.
#[derive(Default)]
struct Formulas {
    form: Form,
    ids: Vec<Id>,
    asked: String,
}

impl Formulas {
    fn add(&mut self, line: &str, id: Id) -> usize {
        let _ = writeln!(self.asked, "F {line}");
        self.ids.push(id);
        self.ids.len() - 1
    }

    fn axis(&mut self, axis: u32) -> usize {
        let id = self.form.put(Step::Axis(axis));
        self.add(&format!("ax {axis}"), id)
    }

    /// As many 64ths.
    fn number(&mut self, mut n: i64) -> usize {
        let mut d = 6;
        let id = self.form.number(n as f64 / 64.0);
        while d > 0 && n % 2 == 0 {
            (n, d) = (n / 2, d - 1);
        }
        self.add(&format!("c {n} {d}"), id)
    }

    fn two(&mut self, name: &str, step: fn(Id, Id) -> Step, a: usize, b: usize) -> usize {
        let id = self.form.put(step(self.ids[a], self.ids[b]));
        self.add(&format!("{name} {a} {b}"), id)
    }

    fn sqrt(&mut self, a: usize) -> usize {
        let id = self.form.put(Step::Sqrt(self.ids[a]));
        self.add(&format!("sqrt {a}"), id)
    }

    /// The way from the middle, across some of the axes, less a radius.
    fn round(&mut self, axes: &[usize], middle: P, radius: i64) -> usize {
        let squares: Vec<usize> = axes
            .iter()
            .map(|axis| {
                let (x, m) = (self.axis(*axis as u32), self.number(middle[*axis]));
                let away = self.two("sub", Step::Sub, x, m);
                self.two("mul", Step::Mul, away, away)
            })
            .collect();
        let sum = squares[1..].iter().fold(squares[0], |sum, square| self.two("add", Step::Add, sum, *square));
        let (long, radius) = (self.sqrt(sum), self.number(radius));
        self.two("sub", Step::Sub, long, radius)
    }
}

/// A made-up model with a mesh that is about it. Lengths are in 64ths of a millimetre.
struct Made {
    mesh: Mesh,
    formula: Formula,
    /// How the trace names the formula: the field and the six bounds.
    name: String,
    asked: String,
    about: Cell,
}

/// A stack of rings between two ends, each ring a height and a radius.
fn turned(sides: usize, rings: &[(f64, f64)], middle: P) -> Mesh {
    let tick = |x: f64| (x * MM as f64 / 64.0).round() as i64;
    let middle = middle.map(|x| x * MM / 64);
    let mut corners = Vec::new();
    for (height, radius) in rings {
        for side in 0..sides {
            let (sin, cos) = (std::f64::consts::TAU * side as f64 / sides as f64).sin_cos();
            corners.push([middle[0] + tick(radius * cos), middle[1] + tick(radius * sin), middle[2] + tick(*height)]);
        }
    }
    let ends = corners.len() as u32;
    corners.extend([rings[0].0, rings[rings.len() - 1].0].map(|height| [middle[0], middle[1], middle[2] + tick(height)]));
    let at = |ring: usize, side: usize| (ring * sides + side % sides) as u32;
    let mut faces = Vec::new();
    for side in 0..sides {
        faces.push([ends, at(0, side + 1), at(0, side)]);
        faces.push([ends + 1, at(rings.len() - 1, side), at(rings.len() - 1, side + 1)]);
        for ring in 1..rings.len() {
            faces.push([at(ring - 1, side), at(ring - 1, side + 1), at(ring, side)]);
            faces.push([at(ring, side), at(ring - 1, side + 1), at(ring, side + 1)]);
        }
    }
    Mesh { corners, faces }
}

fn made(chance: &mut Chance) -> Made {
    let mut all = Formulas::default();
    let middle = chance.point(40);
    let size: P = [0; 3].map(|_| chance.between(60, 200));
    // As the mesh has it: a little off, or not.
    let off = |chance: &mut Chance| if chance.one_in(2) { 0 } else { chance.between(-6, 6) };
    let mut reach = size;
    let sides = chance.between(7, 12) as usize;
    let (field, mesh) = match chance.below(3) {
        0 => {
            reach = [size[0]; 3];
            let field = all.round(&[0, 1, 2], middle, size[0]);
            let (radius, levels) = ((size[0] + off(chance)) as f64, 5);
            let rings = (1..=levels).map(|level| {
                let (sin, cos) = (std::f64::consts::PI * f64::from(level) / f64::from(levels + 1)).sin_cos();
                (-radius * cos, radius * sin)
            });
            let mut mesh = turned(sides, &rings.collect::<Vec<_>>(), middle);
            let last = mesh.corners.len() - 1;
            for (corner, sign) in [(last - 1, -1), (last, 1)] {
                mesh.corners[corner][2] = middle[2] * MM / 64 + sign * (radius * MM as f64 / 64.0) as i64;
            }
            (field, mesh)
        }
        1 => {
            reach = [size[0], size[0], size[2]];
            let field = all.round(&[0, 1], middle, size[0]);
            let (radius, height) = ((size[0] + off(chance)) as f64, (size[2] + off(chance)) as f64);
            (field, turned(sides, &[(-height, radius), (height, radius)], middle))
        }
        _ => {
            // Nothing but the box it is cut off at.
            let field = all.number(-64);
            let [lo, hi] = [-1, 1].map(|sign| -> P { std::array::from_fn(|axis| (middle[axis] + sign * size[axis] + off(chance)) * MM / 64) });
            let corners = (0..8).map(|n| [0, 1, 2].map(|axis| if n >> axis & 1 == 1 { hi[axis] } else { lo[axis] })).collect();
            let faces = vec![[0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]];
            (field, Mesh { corners, faces })
        }
    };
    // Round what is round, and along what is straight.
    let ends: Vec<usize> = (0..6).map(|end| {
        let (axis, sign) = (end / 2, if end % 2 == 0 { -1 } else { 1 });
        let more = if chance.one_in(8) { chance.between(-10, 10) } else if field > 9 && (axis < 2 || reach[2] == reach[0]) { 32 } else { 0 };
        all.number(middle[axis] + sign * (reach[axis] + more))
    }).collect();
    let model = Model { field: all.ids[field], bounds: [0, 2, 4].map(|k| [all.ids[ends[k]], all.ids[ends[k + 1]]]) };
    let formula = Formula::new(&mut all.form, model);
    let name = format!("{field} {}", listed(ends.iter().map(|end| *end as i64)));
    let mut asked = all.asked;
    let faces = mesh.faces.iter().flatten().map(|corner| i64::from(*corner));
    let _ = writeln!(asked, "M {} {}", listed(mesh.corners.iter().flatten().copied()), listed(faces));
    let _ = writeln!(asked, "flats {}", listed(mesh.faces.iter().flat_map(|face| normal(mesh.corners_of(*face)))));
    let about = Cell {
        lo: std::array::from_fn(|axis| (middle[axis] - reach[axis] - 50) * MM / 64 + 77),
        hi: std::array::from_fn(|axis| (middle[axis] + reach[axis] + 51) * MM / 64 - 333),
    };
    Made { mesh, formula, name, asked, about }
}

fn cross(a: P, b: P) -> P {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/// Every plane that can part a box from a triangle: as Lean is given them.
fn plane(zone: &Zone, face: [P; 3]) -> Option<P> {
    let axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    let [a, b, c] = face;
    let edges = [sub(b, a), sub(c, b), sub(a, c)];
    let all = axes.into_iter().chain([cross(edges[0], sub(c, a))]).chain(edges.into_iter().flat_map(|edge| axes.map(|axis| cross(edge, axis))));
    all.flat_map(|n| [n, n.map(|x| -x)]).find(|n| zone.is_parted(*n, face))
}

/// How a cell is cut, or how much larger its room is.
#[derive(Clone, Copy)]
enum Node {
    Leaf(i64),
    Cut { keep: i64, axis: usize, at: i64 },
}

/// Looks for a way to cut.
struct Search<'a> {
    chance: &'a mut Chance,
    about: Cell,
    small: i64,
    rough: i64,
    nodes: Vec<Node>,
}

impl Guide for Search<'_> {
    fn margins(&self, cell: &Cell) -> [i64; 2] {
        let half = (0..3).map(|axis| cell.hi[axis] - cell.lo[axis]).max().unwrap_or(0) / 2;
        [half, if half < self.rough * 2 { half.max(self.rough) } else { half }]
    }

    fn looks(&self, _: &Cell, _: usize) -> bool {
        true
    }

    fn plane(&self, zone: &Zone, face: [P; 3]) -> Option<P> {
        plane(zone, face)
    }

    fn cut(&mut self, leaf: &Leaf) -> Option<(usize, i64)> {
        let Cell { lo, hi } = leaf.cell;
        let size: P = std::array::from_fn(|axis| hi[axis] - lo[axis]);
        let round = (0..3).find_map(|axis| [self.about.lo[axis], self.about.hi[axis]].into_iter().find(|at| lo[axis] < *at && *at < hi[axis]).map(|at| (axis, at)));
        let is_done = matches!(leaf.state, State::Free(Some(_)) | State::Sheet { .. }) && !self.chance.one_in(60);
        let is_out = !self.about.has(lo) || !self.about.has(hi);
        let axis = (0..3).max_by_key(|axis| size[*axis])?;
        let cut = round.or_else(|| (!is_done && !is_out && size[axis] > self.small).then(|| (axis, lo[axis] + size[axis] / 2)));
        let keep = self.margins(&leaf.cell).into_iter().max().unwrap_or(0);
        self.nodes.push(cut.map_or(Node::Leaf(lo[0] - leaf.room.lo[0]), |(axis, at)| Node::Cut { keep, axis, at }));
        cut
    }

    fn is_over(&self) -> bool {
        self.nodes.len() > 500
    }
}

/// Cuts as it was told.
struct Replay<'a> {
    nodes: &'a [Node],
    next: usize,
}

impl Guide for Replay<'_> {
    fn margins(&self, _: &Cell) -> [i64; 2] {
        match self.nodes[self.next] {
            Node::Leaf(wide) => [wide; 2],
            Node::Cut { keep, .. } => [keep; 2],
        }
    }

    fn looks(&self, _: &Cell, _: usize) -> bool {
        true
    }

    fn plane(&self, zone: &Zone, face: [P; 3]) -> Option<P> {
        plane(zone, face)
    }

    fn cut(&mut self, _: &Leaf) -> Option<(usize, i64)> {
        self.next += 1;
        if let Node::Cut { axis, at, .. } = self.nodes[self.next - 1] { Some((axis, at)) } else { None }
    }

    fn is_over(&self) -> bool {
        false
    }
}

/// All that is needed to show that a mesh follows a formula.
#[derive(Clone)]
struct Plan {
    over: Cell,
    within: i64,
    nodes: Vec<Node>,
    walk: Vec<Pass>,
    /// For each cell.
    near: Vec<Option<Near>>,
}

impl Plan {
    fn passes(&self, made: &Made) -> bool {
        let Some(mut matching) = Matching::new(&made.mesh, &made.formula, self.over, self.within, &mut Replay { nodes: &self.nodes, next: 0 }) else { return false };
        // Lean is told what the checker makes of the cuts, so these are looked at here: no room is wider than the distance.
        let wide = |leaf: &Leaf| leaf.room.hi[0] - leaf.cell.hi[0];
        assert!(matching.leaves().iter().all(|leaf| (0..=self.within).contains(&wide(leaf))), "a room is as wide as the distance at most");
        self.walk.iter().all(|pass| matching.tell(*pass)) && {
            // And one cell, settled over and over, is not all of them.
            if self.near.len() > 1 {
                let mut again = Matching::new(&made.mesh, &made.formula, self.over, self.within, &mut Replay { nodes: &self.nodes, next: 0 }).expect("it was made before");
                self.walk.iter().for_each(|pass| _ = again.tell(*pass));
                self.near.iter().for_each(|_| _ = again.settle(0, self.near[0].as_ref()));
                assert!(!again.is_shown(), "every cell has to be settled");
            }
            for (own, near) in self.near.iter().enumerate() {
                matching.settle(own, near.as_ref());
            }
            matching.is_shown()
        }
    }

    fn written(&self, made: &Made) -> String {
        let mut words = vec![format!("follows {} {}", self.within, made.name), listed(self.over.lo.into_iter().chain(self.over.hi))];
        let mut near = self.near.iter();
        let known = |known: Known| match known {
            Known::In((leaf, is_above), at) => format!("i,{leaf},{},{}", u8::from(is_above), listed(at)),
            Known::Seen { from, ray } => format!("s,{},{}", listed(from), listed(ray)),
        };
        // The checker takes no more than the distance, whatever it is told.
        let taken = |wide: i64| wide.clamp(0, self.within);
        let nodes = self.nodes.iter().map(|node| match *node {
            Node::Cut { keep, axis, at } => format!("c,{},{axis},{at}", taken(keep)),
            Node::Leaf(wide) => match near.next().copied().flatten() {
                None => format!("l,{}", taken(wide)),
                Some(Near { full, air, filled, empty }) => format!("n,{},{},{},{},{}", taken(wide), known(full), known(air), listed(filled), listed(empty)),
            },
        });
        words.push(nodes.collect::<Vec<_>>().join(","));
        let open = |(leaf, is_above): Open| format!("{leaf},{}", u8::from(is_above));
        let walk = self.walk.iter().map(|pass| match pass {
            Pass::Look { open: own, from, ray } => format!("l,{},{},{}", open(*own), listed(*from), listed(*ray)),
            Pass::Over { from, to, at } => format!("o,{},{},{}", open(*from), open(*to), listed(*at)),
        });
        let walk = walk.collect::<Vec<_>>().join(",");
        words.push(if walk.is_empty() { "-".to_owned() } else { walk });
        words.join(" ")
    }
}

/// Places in the open parts of a leaf.
fn places(leaf: &Leaf, chance: &mut Chance) -> Vec<P> {
    let mut all: Vec<P> = (0..12).map(|_| chance.within(&leaf.room)).collect();
    all.extend((0..6).map(|_| chance.within(&leaf.cell)));
    if let State::Sheet { n, low, high } = leaf.state {
        let long = dot(n, n) as f64;
        for side in [low, high] {
            for _ in 0..6 {
                let from = chance.within(&leaf.cell);
                let by = (side as f64 / PARTS as f64 - dot(n, from) as f64) / long;
                let more = if side == low { -1.0 } else { 1.0 } * chance.between(4, leaf.room.hi[0] - leaf.cell.hi[0] + 4) as f64 / long.sqrt();
                all.push(std::array::from_fn(|axis| from[axis] + (n[axis] as f64 * (by + more)).round() as i64));
            }
        }
    }
    all
}

/// What a leaf shows, with all triangles that no plane parts from its room.
fn states(made: &Made, leaves: &[Leaf], chance: &mut Chance, ask: &mut impl FnMut(String, String)) {
    for _ in 0..12 {
        let leaf = leaves[chance.below(leaves.len() as u64) as usize];
        let wide = leaf.room.hi[0] - leaf.cell.hi[0];
        let faces: Vec<u32> = (0..made.mesh.faces.len() as u32).filter(|face| plane(&leaf.room.grown(), made.mesh.corners_of(made.mesh.faces[*face as usize])).is_none()).collect();
        let answer = match state(&made.mesh, &made.formula, &faces, &leaf.room, wide, &mut Vec::new()) {
            State::Free(side) => format!("free {side:?}").to_lowercase(),
            State::Sheet { n, low, high } => format!("{} {low} {high}", listed(n)),
            State::Crossed => "crossed".to_owned(),
        };
        ask(format!("room {wide} {} {}", made.name, listed(leaf.cell.lo.into_iter().chain(leaf.cell.hi))), answer);
    }
}

fn ray(mesh: &Mesh, from: P, chance: &mut Chance) -> Option<(P, i64)> {
    (0..6).find_map(|_| {
        let way = chance.point(1000);
        mesh.winds(way, from).map(|winds| (way, winds))
    })
}

/// Looks for a plan.
fn plan(made: &Made, over: Cell, within: i64, chance: &mut Chance, ask: &mut impl FnMut(String, String)) -> Option<Plan> {
    let mut search = Search { about: made.about, small: within / 3, rough: within / 4, nodes: Vec::new(), chance: &mut *chance };
    let mut matching = Matching::new(&made.mesh, &made.formula, over, within, &mut search)?;
    let nodes = search.nodes;
    let leaves = matching.leaves().to_vec();
    states(made, &leaves, chance, ask);
    let mut walk = Vec::new();
    let mut joins: Vec<Vec<(Open, P)>> = vec![Vec::new(); leaves.len() * 2];
    let name = |(leaf, is_above): Open| leaf * 2 + usize::from(is_above);
    for own in 0..leaves.len() {
        for at in places(&leaves[own], chance) {
            for is_above in [false, true].into_iter().filter(|side| holds(&leaves, (own, *side), at)) {
                for other in (0..leaves.len()).filter(|other| *other != own && leaves[*other].room.grown().holds(at)) {
                    for side in [false, true].into_iter().filter(|side| holds(&leaves, (other, *side), at)) {
                        joins[name((own, is_above))].push(((other, side), at));
                        joins[name((other, side))].push(((own, is_above), at));
                    }
                }
            }
        }
    }
    for own in 0..leaves.len() * 2 {
        let own = (own / 2, own % 2 == 1);
        if matching.known(own).is_some() {
            continue;
        }
        let Some(from) = places(&leaves[own.0], chance).into_iter().find(|at| holds(&leaves, own, *at)) else { continue };
        let Some((ray, _)) = ray(&made.mesh, from, chance) else { continue };
        let look = Pass::Look { open: own, from, ray };
        if matching.tell(look) {
            walk.push(look);
        }
        let mut next = vec![own];
        while let Some(from) = next.pop() {
            for (to, at) in &joins[name(from)] {
                let over = Pass::Over { from, to: *to, at: *at };
                if matching.known(*to).is_none() && matching.tell(over) {
                    walk.push(over);
                    next.push(*to);
                }
            }
        }
    }
    let mut near = Vec::new();
    for own in 0..leaves.len() {
        if matching.settle(own, None) {
            near.push(None);
            continue;
        }
        let cell = leaves[own].cell;
        let (mut full, mut air, mut filled, mut empty) = (None, None, None, None);
        let around = Cell { lo: cell.lo.map(|x| x - within), hi: cell.hi.map(|x| x + within) };
        for _ in 0..200 {
            let p = chance.within(&around);
            if cell.far(p) > i128::from(within) * i128::from(within) {
                continue;
            }
            let place = match made.formula.side(&round(p, 0), &mut Vec::new()) {
                Some(true) => &mut filled,
                _ => &mut empty,
            };
            place.get_or_insert(p);
            if full.is_some() && air.is_some() {
                continue;
            }
            let parts = (0..leaves.len() * 2).map(|part| (part / 2, part % 2 == 1)).filter(|open| holds(&leaves, *open, p));
            let known = parts.filter_map(|open| Some((Known::In(open, p), matching.known(open)?))).next();
            let known = if chance.one_in(3) { None } else { known };
            let known = known.or_else(|| ray(&made.mesh, p, chance).map(|(ray, winds)| (Known::Seen { from: p, ray }, winds)));
            if let Some((known, winds)) = known {
                if winds > 0 { &mut full } else { &mut air }.get_or_insert(known);
            }
        }
        let all = full.zip(air).zip(filled.zip(empty)).map(|((full, air), (filled, empty))| Near { full, air, filled, empty });
        matching.settle(own, all.as_ref());
        near.push(all);
    }
    let is_shown = matching.is_shown();
    let plan = Plan { over, within, nodes, walk, near };
    assert!(plan.passes(made) == is_shown, "the same cuts and places show the same");
    Some(plan)
}

/// One thing about it is changed.
fn spoiled(plan: &Plan, chance: &mut Chance) -> Plan {
    let mut plan = plan.clone();
    let nudge = |p: &mut P, chance: &mut Chance| p[chance.below(3) as usize] += chance.between(-(MM / 2), MM / 2);
    match chance.below(9) {
        0 => plan.within = plan.within * chance.between(2, 9) / 10,
        1 => {
            let place = chance.below(plan.nodes.len() as u64) as usize;
            match &mut plan.nodes[place] {
                Node::Leaf(wide) => *wide = chance.between(-1, *wide * 2),
                Node::Cut { keep, .. } => *keep = chance.between(-1, *keep),
            }
        }
        2 => {
            // Every room a little smaller, or as large as it can be.
            let share = chance.between(2, 40);
            for node in &mut plan.nodes {
                if let Node::Leaf(wide) = node {
                    *wide = (*wide * share / 20).min(plan.within);
                }
            }
        }
        3 | 4 if !plan.walk.is_empty() => {
            let place = chance.below(plan.walk.len() as u64) as usize;
            match &mut plan.walk[place] {
                Pass::Look { from, ray, .. } => nudge(if chance.one_in(2) { from } else { ray }, chance),
                Pass::Over { at, to, from } => match chance.below(4) {
                    0 => to.1 = !to.1,
                    1 => from.1 = !from.1,
                    _ => nudge(at, chance),
                },
            }
        }
        5 if !plan.walk.is_empty() => _ = plan.walk.remove(chance.below(plan.walk.len() as u64) as usize),
        // The last few parts stay unknown.
        6 => plan.walk.truncate(plan.walk.len().saturating_sub(chance.below(6) as usize + 1)),
        _ => {
            let some: Vec<usize> = (0..plan.near.len()).filter(|own| plan.near[*own].is_some()).collect();
            if let Some(own) = some.get(chance.below(some.len().max(1) as u64) as usize) {
                let near = plan.near[*own].as_mut().expect("it is one of those that are there");
                match chance.below(10) {
                    // One place does for both, where the other kind has to be.
                    6 => near.empty = near.filled,
                    7 => near.filled = near.empty,
                    8 => near.air = near.full,
                    9 => near.full = near.air,
                    0 => std::mem::swap(&mut near.full, &mut near.air),
                    1 => std::mem::swap(&mut near.filled, &mut near.empty),
                    2 => nudge(&mut near.filled, chance),
                    3 => nudge(&mut near.empty, chance),
                    4 => plan.near[*own] = None,
                    _ => match if chance.one_in(2) { &mut near.full } else { &mut near.air } {
                        Known::In(open, at) => if chance.one_in(2) { nudge(at, chance) } else { open.1 = !open.1 },
                        Known::Seen { from, .. } => nudge(from, chance),
                    },
                }
            }
        }
    }
    plan
}

/// What a triangle has of a box, and what the formula is in it: numbers, not just whether they are small enough.
fn numbers(made: &Made, chance: &mut Chance, ask: &mut impl FnMut(String, String)) {
    for _ in 0..8 {
        let corners = made.mesh.corners_of(made.mesh.faces[chance.below(made.mesh.faces.len() as u64) as usize]);
        let flat = if chance.one_in(5) { chance.point(3) } else { normal(corners) };
        let half = [MM / 200, MM / 10, MM][chance.below(3) as usize];
        let (at, wide) = (corners[chance.below(3) as usize], [0; 3].map(|_| chance.between(0, half)));
        let room = Cell { lo: std::array::from_fn(|axis| at[axis] - wide[axis]), hi: std::array::from_fn(|axis| at[axis] + wide[2 - axis]) };
        let span = |room: &Cell| listed(room.lo.into_iter().chain(room.hi));
        let n = if chance.one_in(2) { chance.point(40) } else { [0, 1, 2].map(|axis| flat[axis] / 64 + chance.between(-9999, 9999)) };
        let (least, most) = across(n, corners, flat, &room);
        ask(format!("across {} {} {} {}", listed(n), listed(corners.into_iter().flatten()), listed(flat), span(&room)), format!("{least} {most}"));
        let form = match made.formula.form(&room, &mut Vec::new()) {
            cells::Form::One(true) => "full".to_owned(),
            cells::Form::One(false) => "air".to_owned(),
            cells::Form::Sheet { n, low, high } => format!("{} {low} {high}", listed(n)),
            cells::Form::Unknown => "none".to_owned(),
        };
        ask(format!("form {} {}", made.name, span(&room)), form);
    }
}

/// Places where the one may have nothing like the other.
fn faults(made: &Made, chance: &mut Chance, ask: &mut impl FnMut(String, bool)) {
    for _ in 0..8 {
        let kinds = [(Fault::Extra, "extra"), (Fault::Lacking, "lacking"), (Fault::Closed, "closed"), (Fault::Hollow, "hollow")];
        let (fault, name) = kinds[chance.below(4) as usize];
        let most = if chance.one_in(2) { MM / 12 } else { MM / 40 };
        let within = chance.between(-1, most);
        // Close to the skin of the mesh, a little out or in.
        let corners = made.mesh.corners_of(made.mesh.faces[chance.below(made.mesh.faces.len() as u64) as usize]);
        let n = normal(corners);
        let by = chance.between(-MM / 6, MM / 6) as f64 / (dot(n, n) as f64).sqrt();
        let at: P = std::array::from_fn(|axis| (corners[0][axis] + corners[1][axis] + corners[2][axis]) / 3 + (n[axis] as f64 * by) as i64);
        let room = fault.room(at, within);
        let planes: Vec<P> = made.mesh.faces.iter().map(|face| plane(&room, made.mesh.corners_of(*face)).unwrap_or([0, 0, 1])).collect();
        let Some((way, _)) = ray(&made.mesh, at, chance) else { continue };
        let question = format!("fails {name} {within} {} {} {} {}", made.name, listed(at), listed(way), listed(planes.iter().flatten().copied()));
        let answer = fault.is_at(&made.mesh, &made.formula, within, at, &Evidence { planes, rays: vec![(at, way)], half: 0 }, &mut Vec::new());
        ask(question, answer);
    }
}

fn main() {
    let corpus = concat!(env!("CARGO_MANIFEST_DIR"), "/../specs/geometry/corpus");
    let mut chance = Chance(20_261_231);
    let (mut asked, mut answered) = (String::new(), Vec::new());
    let mut answer = |asked: &mut String, question: &str, answer: String| {
        asked.push_str(question);
        asked.push('\n');
        answered.push(answer);
    };
    for turn in 0..60 {
        let made = made(&mut chance);
        assert!(made.mesh.is_closed(), "every made-up mesh is closed");
        asked.push('\n');
        asked.push_str(&made.asked);
        numbers(&made, &mut chance, &mut |question, own| answer(&mut asked, &question, own));
        let yes = |is_so: bool| if is_so { "yes" } else { "no" }.to_owned();
        faults(&made, &mut chance, &mut |question, is_so| answer(&mut asked, &question, yes(is_so)));
        let over = if turn % 4 == 0 {
            EVERYWHERE
        } else {
            // A box about some of its skin.
            let corner = made.mesh.corners[chance.below(made.mesh.corners.len() as u64) as usize];
            let side = chance.point(MM / 2).map(|x| x.abs() + MM / 9);
            Cell { lo: std::array::from_fn(|axis| corner[axis] - side[axis]), hi: std::array::from_fn(|axis| corner[axis] + side[2 - axis]) }
        };
        let within = if turn % 4 == 0 { MM * 4 / 3 } else { chance.between(MM / 4, MM * 2 / 3) };
        let Some(plan) = plan(&made, over, within, &mut chance, &mut |question, own| answer(&mut asked, &question, own)) else { continue };
        answer(&mut asked, &plan.written(&made), yes(plan.passes(&made)));
        for _ in 0..if turn % 4 == 0 { 1 } else { 5 } {
            let spoiled = spoiled(&plan, &mut chance);
            answer(&mut asked, &spoiled.written(&made), yes(spoiled.passes(&made)));
        }
    }
    let (questions, expected) = (format!("{corpus}/follows.trace"), format!("{corpus}/follows.expected"));
    if std::env::args().any(|word| word == "--write") {
        std::fs::write(&questions, &asked).expect("the corpus can be written");
        println!("{} questions written", answered.len());
    } else {
        let read = |path: &str| std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
        assert!(read(&questions) == asked, "the questions have changed: run this with --write, then have Lean answer them");
        let lean = read(&expected);
        let lean: Vec<&str> = lean.lines().collect();
        let differ: Vec<_> = answered.iter().zip(&lean).enumerate().filter(|(_, (rust, lean))| rust != lean).collect();
        let lines: Vec<&str> = asked.lines().filter(|line| ["across ", "form ", "room ", "follows ", "fails "].iter().any(|kind| line.starts_with(kind))).collect();
        for (at, (rust, lean)) in differ.iter().take(20) {
            println!("answer {}: here {rust}, in Lean {lean}: {}", at + 1, lines[*at].chars().take(200).collect::<String>());
        }
        println!("{} answers, {} of them different from Lean's", answered.len(), differ.len());
        for kind in ["follows", "fails extra", "fails lacking", "fails closed", "fails hollow"] {
            let of = |answer: &str| lines.iter().zip(&answered).filter(|(line, own)| line.starts_with(kind) && *own == answer).count();
            println!("{kind}: {} times yes, {} times no", of("yes"), of("no"));
        }
        std::process::exit(i32::from(!differ.is_empty() || answered.len() != lean.len()));
    }
}
