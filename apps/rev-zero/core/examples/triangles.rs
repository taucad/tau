//! Compares the checker of claims about triangles with the one that is proved: the same questions, answered here and by Lean.
//!
//! `cargo run --release --example triangles` asks made-up questions about made-up meshes, and fails when an answer differs from
//! `specs/geometry/corpus/triangles.expected`, which `PromisesOracle.lean` gave. With `--write` it writes the questions anew,
//! after which `node tools/formal/src/cli.ts update apps/rev-zero` has Lean answer them.

// The checker's own source, as the app has it.
#[allow(dead_code)]
#[path = "../src/claims/triangles.rs"]
mod triangles;
#[path = "../src/claims/gap.rs"]
mod gap;
#[allow(dead_code)]
#[path = "../src/claims/reads.rs"]
mod reads;

use std::fmt::Write as _;

use gap::{Pairs, Spot, WHOLE, Walk, is_shared, is_tight, keeps};
use triangles::{Evidence, Mesh, P, Zone, dot, shows, shows_exactly, sub};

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
}

#[derive(Default)]
struct Trace {
    asked: String,
    answered: Vec<String>,
}

fn listed(numbers: impl IntoIterator<Item = i64>) -> String {
    let all: Vec<String> = numbers.into_iter().map(|n| n.to_string()).collect();
    if all.is_empty() { "-".to_owned() } else { all.join(",") }
}

fn written(zone: &Zone) -> String {
    let round: String = zone.round.iter().map(|round| if *round { '1' } else { '0' }).collect();
    format!("{round},{}", listed(zone.lo.into_iter().chain(zone.hi).chain([zone.r])))
}

fn yes(is_so: bool) -> String {
    if is_so { "yes" } else { "no" }.to_owned()
}

impl Trace {
    fn ask(&mut self, question: &str, answer: String) {
        self.asked.push_str(question);
        self.asked.push('\n');
        self.answered.push(answer);
    }

    fn mesh(&mut self, mesh: &Mesh) {
        let faces = mesh.faces.iter().flatten().map(|corner| i64::from(*corner));
        writeln!(self.asked, "M {} {}", listed(mesh.corners.iter().flatten().copied()), listed(faces)).expect("a string can be written to");
        self.ask("C", yes(mesh.is_closed()));
        // Just what it is, and a little beside it at either end.
        let volume = mesh.volume6();
        for (least, most) in [(volume, volume), (volume + 1, volume + 9), (volume - 9, volume - 1)] {
            self.ask(&format!("V {least} {most}"), format!("{volume} {}", yes(mesh.is_closed() && mesh.weighs(least, most))));
        }
    }
}

/// A box, its corners in the order of the bits of their number.
fn block(low: P, high: P) -> Mesh {
    let corners = (0..8).map(|n| [0, 1, 2].map(|axis| if n >> axis & 1 == 1 { high[axis] } else { low[axis] })).collect();
    let faces = vec![
        [0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4],
        [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5],
    ];
    Mesh { corners, faces }
}

/// A ring with corners on two circles, or on one circle about nothing.
fn pipe(sides: usize, inner: f64, outer: f64, height: i64) -> Mesh {
    let mut corners = Vec::new();
    for (out, level) in [(inner, 0), (outer, 0), (outer, height), (inner, height)] {
        for side in 0..sides {
            let (sin, cos) = (std::f64::consts::TAU * side as f64 / sides as f64).sin_cos();
            corners.push([(out * cos).round() as i64, (out * sin).round() as i64, level]);
        }
    }
    let mut faces = Vec::new();
    for loop_ in 0..4 {
        for side in 0..sides {
            let at = |loop_: usize, side: usize| (loop_ % 4 * sides + side % sides) as u32;
            faces.push([at(loop_, side), at(loop_ + 1, side), at(loop_, side + 1)]);
            faces.push([at(loop_, side + 1), at(loop_ + 1, side), at(loop_ + 1, side + 1)]);
        }
    }
    // The first loop to the second is the bottom, which is seen from below.
    let turned = faces.into_iter().map(|[a, b, c]| [a, c, b]).collect();
    Mesh { corners, faces: turned }
}

fn joined(mut a: Mesh, b: Mesh) -> Mesh {
    let start = a.corners.len() as u32;
    a.corners.extend(b.corners);
    a.faces.extend(b.faces.into_iter().map(|face| face.map(|corner| corner + start)));
    a
}

/// Split some triangles at the middle of a side, on both sides of it, which leaves some that have no width.
fn split(mut mesh: Mesh, chance: &mut Chance) -> Mesh {
    let place = chance.below(mesh.faces.len() as u64) as usize;
    let [a, b, _] = mesh.faces[place];
    let middle = [0, 1, 2].map(|axis| (mesh.corners[a as usize][axis] + mesh.corners[b as usize][axis]) / 2);
    let new = mesh.corners.len() as u32;
    mesh.corners.push(middle);
    // The one below keeps its side and gets a triangle of no width beside it.
    let [a, b, c] = mesh.faces.swap_remove(place);
    mesh.faces.extend([[a, new, c], [new, b, c], [a, b, new]]);
    mesh
}

fn made(chance: &mut Chance) -> Mesh {
    let small = |chance: &mut Chance| {
        let low = chance.point(6);
        block(low, low.map(|x| x + chance.between(1, 9)))
    };
    let mut mesh = match chance.below(6) {
        0 => small(chance),
        1 => joined(small(chance), small(chance)),
        2 => pipe(chance.between(3, 9) as usize, 400.0, 700.0, 500),
        3 => pipe(12, 9e8, 1.0e9, 1 << 30),
        4 => {
            // A room within a block.
            let mut inner = block([-3; 3], [3; 3]);
            inner.faces.iter_mut().for_each(|face| face.swap(1, 2));
            joined(block([-8; 3], [8; 3]), inner)
        }
        _ => Mesh { corners: (0..4).map(|_| chance.point(9)).collect(), faces: vec![[0, 1, 2], [0, 2, 3], [0, 3, 1], [1, 3, 2]] },
    };
    if chance.one_in(3) {
        mesh = split(mesh, chance);
    }
    if chance.one_in(8) {
        mesh.faces.iter_mut().for_each(|face| face.swap(0, 1));
    }
    if chance.one_in(6) {
        let place = chance.below(mesh.faces.len() as u64) as usize;
        if chance.one_in(2) { mesh.faces[place].swap(1, 2) } else { mesh.faces.swap_remove(place); }
    }
    mesh
}

/// Any region of about the size of the mesh.
fn zone(mesh: &Mesh, chance: &mut Chance) -> Zone {
    let size = mesh.corners.iter().flatten().fold(1, |most, x| most.max(x.abs()));
    let round = [[false; 3], [true, true, false], [true, false, true], [false, true, true], [true; 3]][chance.below(5) as usize];
    let some = |chance: &mut Chance| [0; 3].map(|_| if chance.one_in(4) { 0 } else { chance.between(-size, size) });
    let (a, b) = (some(chance), some(chance));
    if chance.one_in(2) {
        // About as large as the mesh is, or a little smaller, which is in it.
        let side = |end: fn(i64, i64) -> i64, axis: usize| mesh.corners.iter().map(|corner| corner[axis]).reduce(end).unwrap_or(0);
        let by = chance.between(-2, 1) * (size / 100).max(1);
        let (lo, hi) = ([0, 1, 2].map(|axis| side(i64::min, axis) - by), [0, 1, 2].map(|axis| side(i64::max, axis) + by));
        let middle = [0, 1, 2].map(|axis| (lo[axis] + hi[axis]) / 2);
        let r = if chance.one_in(2) { size.min((1 << 30) / 2) * 2 } else { (hi[0] - lo[0]).max(0) / 2 };
        return Zone { round, lo: [0, 1, 2].map(|axis| if round[axis] { middle[axis] } else { lo[axis] }), hi, r };
    }
    let share = chance.between(1, 6);
    Zone {
        round,
        lo: [0, 1, 2].map(|axis| if round[axis] { a[axis] } else { a[axis].min(b[axis]) }),
        hi: [0, 1, 2].map(|axis| a[axis].max(b[axis])),
        r: if round[0] || round[1] { (size / share).min(1 << 30) } else { 0 },
    }
}

/// A plane for each triangle, found by trying, and now and then a wrong one.
fn planes(mesh: &Mesh, zone: &Zone, far: &[i64], chance: &mut Chance) -> Vec<P> {
    let mut found: Vec<P> = Vec::new();
    for (place, face) in mesh.faces.iter().enumerate() {
        let zone = &far.get(place).and_then(|e| zone.grown(*e)).unwrap_or(*zone);
        let corners = mesh.corners_of(*face);
        let straight = (0..6).map(|n| [0, 1, 2].map(|axis| if n / 2 == axis { 1 - n % 2 * 2 } else { 0 }));
        // Across the triangle, and from the middle of the zone to each side of it.
        let [a, b, c] = corners.map(|corner| corner.map(|x| x as f64));
        let less = |a: [f64; 3], b: [f64; 3]| [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
        let (u, v) = (less(b, a), less(c, a));
        let across = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        let to = |from: [f64; 3], to: [f64; 3]| {
            let out = [0, 1, 2].map(|axis| (from[axis] + to[axis]) / 2.0 - zone.lo[axis] as f64);
            [0, 1, 2].map(|axis| if zone.round[axis] { out[axis] } else { 0.0 })
        };
        let aimed = [across, across.map(|x| -x), to(a, b), to(b, c), to(c, a), to(a, a), to(b, b), to(c, c)].map(|n| {
            let most = n.iter().fold(1.0_f64, |most, x| most.max(x.abs()));
            n.map(|x| (x / most * f64::from(1 << 26)).round() as i64)
        });
        let more: Vec<P> = (0..60).map(|n| chance.point(if n < 30 { 5 } else { 1 << 26 })).collect();
        found.push(straight.chain(aimed).chain(more).find(|n| zone.is_parted(*n, corners)).unwrap_or([0; 3]));
    }
    if chance.one_in(6) {
        let place = chance.below(found.len() as u64) as usize;
        if chance.one_in(2) { found[place] = chance.point(5) } else { found.truncate(place) }
    }
    found
}

fn inside(zone: &Zone, chance: &mut Chance) -> P {
    [0, 1, 2].map(|axis| {
        if zone.round[axis] {
            zone.lo[axis] + chance.between(-zone.r / 2, zone.r / 2)
        } else {
            chance.between(zone.lo[axis], zone.hi[axis])
        }
    })
}

fn regions(trace: &mut Trace, mesh: &Mesh, chance: &mut Chance) {
    let zone = zone(mesh, chance);
    let p = if chance.one_in(4) { chance.point(9) } else { inside(&zone, chance) };
    trace.ask(&format!("I {} {}", written(&zone), listed(p)), format!("{} {}", yes(zone.holds(p)), yes(zone.has(p))));
    let is_within = mesh.is_closed() && mesh.faces.iter().all(|face| mesh.corners_of(*face).iter().all(|corner| zone.has(*corner)));
    trace.ask(&format!("W {}", written(&zone)), yes(is_within));
    let evidence = Evidence { planes: planes(mesh, &zone, &[], chance), rays: vec![(p, chance.point(4000))], half: 0 };
    shown(trace, mesh, &zone, None, &evidence);
    read(trace, mesh, &zone, None, &evidence);
    exactly(trace, mesh, &zone, None, evidence, chance);
}

fn told_of(faces: &[reads::Tri]) -> String {
    listed(faces.iter().flatten().flatten().copied())
}

/// What a claim about the zone reads, with one ray that may be bad, and what is outside.
fn read(trace: &mut Trace, mesh: &Mesh, zone: &Zone, hole: Option<i64>, evidence: &Evidence) {
    trace.ask(&format!("outside {}", written(zone)), told_of(&reads::outside(mesh, zone)));
    // A plane for each triangle is what the app always has.
    let Some((at, along)) = evidence.rays.first().filter(|_| evidence.planes.len() == mesh.faces.len()) else { return };
    let mut planes = evidence.planes.iter().copied();
    let read = Some(mesh).filter(|mesh| mesh.is_closed());
    let read = read.and_then(|mesh| reads::reads(mesh, zone, hole, *at, *along, |_| planes.next().unwrap_or([0; 3])));
    let question = format!(
        "reads {} {} {} {} {}",
        written(zone),
        hole.map_or("-".to_owned(), |hole| hole.to_string()),
        listed(evidence.planes.iter().flatten().copied()),
        listed(*at),
        listed(*along)
    );
    trace.ask(&question, read.map_or("none".to_owned(), |read| format!("{} {}", read.winds, told_of(&read.faces))));
}

/// The same of the exact shape, where each triangle may be off by a number of its own.
fn exactly(trace: &mut Trace, mesh: &Mesh, zone: &Zone, hole: Option<i64>, evidence: Evidence, chance: &mut Chance) {
    // Its own row of numbers, so that the other questions stay as they were.
    let chance = &mut Chance(!chance.0);
    let size = mesh.corners.iter().flatten().fold(1, |most, x| most.max(x.abs()));
    // Sums that no longer fit are refused here and not in Lean, which has no such end.
    let most = (size / [400, 60, 8][chance.below(3) as usize]).max(1);
    if zone.r + most > 1 << 30 {
        return;
    }
    let mut far: Vec<i64> = mesh.faces.iter().map(|_| chance.between(1, most)).collect();
    let planes = planes(mesh, zone, &far, chance);
    if chance.one_in(6) {
        let place = chance.below(far.len() as u64) as usize;
        if chance.one_in(2) { far[place] = chance.between(-1, 0) } else { far.truncate(place) }
    }
    let evidence = Evidence { planes, ..evidence };
    for is_full in [true, false] {
        let answer = mesh.is_closed() && shows_exactly(mesh, zone, hole, is_full, &evidence, &far);
        trace.ask(&format!("{} {}", asked("exact", zone, hole, is_full, &evidence), listed(far.iter().copied())), yes(answer));
    }
}

/// A region in a block, or in the room within one, about as far from the skin as the exact shape may be off.
fn spared(trace: &mut Trace, chance: &mut Chance) {
    let size = 1 << chance.between(4, 26);
    let mut mesh = block([-size; 3], [size; 3]);
    let is_room = chance.one_in(2);
    if is_room {
        mesh.faces.iter_mut().for_each(|face| face.swap(1, 2));
        mesh = joined(mesh, block([-3 * size; 3], [3 * size; 3]));
    }
    trace.mesh(&mesh);
    let most = chance.between(1, size / 4);
    let far: Vec<i64> = mesh.faces.iter().map(|_| if chance.one_in(3) { most } else { chance.between(1, most) }).collect();
    let round = [[false; 3], [true, true, false], [true, false, true], [false, true, true], [true; 3]][chance.below(5) as usize];
    // Enough by one or two, just enough, or too little by one.
    let end = size - most - chance.between(-1, 2);
    let zone = Zone {
        round,
        lo: round.map(|round| if round { 0 } else { -end }),
        hi: round.map(|round| if round { 0 } else { end }),
        r: if round[0] || round[1] { end } else { -i64::from(chance.one_in(8)) },
    };
    let evidence = Evidence { planes: planes(&mesh, &zone, &far, chance), rays: vec![(inside(&zone, chance), chance.point(4000))], half: 0 };
    for is_full in [true, false] {
        let answer = mesh.is_closed() && shows_exactly(&mesh, &zone, None, is_full, &evidence, &far);
        trace.ask(&format!("{} {}", asked("exact", &zone, None, is_full, &evidence), listed(far.iter().copied())), yes(answer));
    }
}

/// A ring of air round a bar that is in its hole, as far from the ring as the exact bar may be off, or a little less.
fn cored(trace: &mut Trace, chance: &mut Chance) {
    let size = 1 << chance.between(4, 22);
    // Its corners are five of these from the axis.
    let part = chance.between(1, size / 8);
    let mesh = block([-3 * part, -4 * part, -size], [3 * part, 4 * part, size]);
    trace.mesh(&mesh);
    let hole = 5 * part + chance.between(1, size);
    let zone = Zone { round: [true, true, false], lo: [0, 0, -size], hi: [0, 0, size], r: 2 * hole + 40 };
    // So far that it would come out on the other side is too far as well.
    let far = if chance.one_in(4) { hole + 5 * part } else { hole - 5 * part } + chance.between(-1, 1);
    let far = vec![far; mesh.faces.len()];
    let count = 16;
    let out = (hole + zone.r) as f64 / 2.0;
    let point = |place: usize| {
        let (sin, cos) = (std::f64::consts::TAU * place as f64 / count as f64).sin_cos();
        [(out * cos).round() as i64, (out * sin).round() as i64, 0]
    };
    let rays = (0..=count).map(|place| (point(place), chance.point(4000))).collect();
    let evidence = Evidence { planes: vec![[0; 3]; mesh.faces.len()], rays, half: count / 2 };
    let answer = mesh.is_closed() && shows_exactly(&mesh, &zone, Some(hole), false, &evidence, &far);
    trace.ask(&format!("{} {}", asked("exact", &zone, Some(hole), false, &evidence), listed(far.iter().copied())), yes(answer));
}

fn asked(what: &str, zone: &Zone, hole: Option<i64>, is_full: bool, evidence: &Evidence) -> String {
    format!(
        "{what} {} {} {} {} {} {}",
        if is_full { "full" } else { "free" },
        written(zone),
        hole.map_or("-".to_owned(), |hole| hole.to_string()),
        listed(evidence.planes.iter().flatten().copied()),
        listed(evidence.rays.iter().flat_map(|(at, along)| at.iter().chain(along).copied())),
        evidence.half
    )
}

fn shown(trace: &mut Trace, mesh: &Mesh, zone: &Zone, hole: Option<i64>, evidence: &Evidence) {
    for is_full in [true, false] {
        trace.ask(&asked("S", zone, hole, is_full, evidence), yes(mesh.is_closed() && shows(mesh, zone, hole, is_full, evidence)));
    }
}

/// The wall of a pipe, or the room in it, looked at from a ring of points that is sometimes too coarse or out of order.
fn walls(trace: &mut Trace, chance: &mut Chance) {
    let axis = chance.below(3) as usize;
    let turned = |p: P| {
        let mut to = [0; 3];
        (0..3).for_each(|from| to[(from + axis + 1) % 3] = p[from]);
        to
    };
    let big = if chance.one_in(4) { 1 << 19 } else { 1 };
    let mut mesh = pipe(chance.between(12, 20) as usize, 500.0 * big as f64, 900.0 * big as f64, 600 * big);
    mesh.corners.iter_mut().for_each(|corner| *corner = turned(*corner));
    trace.mesh(&mesh);
    let is_wall = chance.one_in(2);
    let (hole, r) = if is_wall { (chance.between(480, 560), chance.between(800, 905)) } else { (chance.between(100, 300), chance.between(400, 510)) };
    let (hole, r) = (hole * big, r * big);
    let mut round = [true; 3];
    round[axis] = false;
    // Mostly as long as the pipe is, and else with some to spare.
    let short = if chance.one_in(3) { 0 } else { chance.between(1, 60) * big };
    let zone = Zone { round, lo: turned([0, 0, short]), hi: turned([0, 0, 600 * big - short]), r };
    let count = [4, 8, 12, 16][chance.below(4) as usize];
    let out = (hole + (r - hole) * 3 / 4) as f64;
    let mut rays: Vec<(P, P)> = (0..=count)
        .map(|place| {
            let (sin, cos) = (std::f64::consts::TAU * place as f64 / count as f64).sin_cos();
            (turned([(out * cos).round() as i64, (out * sin).round() as i64, 300 * big]), chance.point(4000))
        })
        .collect();
    let mut half = count / 2;
    if chance.one_in(5) {
        match chance.below(3) {
            0 => half = chance.below(count as u64 + 2) as usize,
            1 => rays.reverse(),
            _ => drop(rays.remove(1)),
        }
    }
    let evidence = Evidence { planes: planes(&mesh, &zone, &[], chance), rays, half };
    shown(trace, &mesh, &zone, Some(hole), &evidence);
    read(trace, &mesh, &zone, Some(hole), &evidence);
    let points: Vec<P> = evidence.rays.iter().map(|(at, _)| *at).collect();
    // One of them above the rod, which seen along the axis is where it should be.
    let mut lifted = points.clone();
    lifted[chance.below(points.len() as u64) as usize][axis] = zone.hi[axis] + chance.between(-1, 1);
    // A ball has no way through, so a ring in it is not enough.
    let ball = Zone { round: [true; 3], ..zone };
    for (zone, hole, points) in [(zone, hole, &points), (zone, -hole, &points), (zone, hole, &lifted), (ball, hole, &points)] {
        let question = format!("ring {} {hole} {} {}", written(&zone), listed(points.iter().flatten().copied()), evidence.half);
        trace.ask(&question, yes(reads::goes_round(&zone, hole, points, evidence.half)));
    }
    exactly(trace, &mesh, &zone, Some(hole), evidence, chance);
}

/// Planes between all pairs, found by trying, where some may be missing.
fn pairs(a: &Mesh, b: &Mesh, gap: i64, first: [usize; 2], second: [usize; 2], chance: &mut Chance) -> Pairs {
    let corners = |mesh: &Mesh, [from, to]: [usize; 2]| mesh.faces[from..to].iter().flat_map(|face| mesh.corners_of(*face)).collect::<Vec<_>>();
    let (one, other) = (corners(a, first), corners(b, second));
    let plane = |n: P| {
        let end = one.iter().map(|corner| dot(n, *corner)).max().unwrap_or(0);
        let wide = other.iter().map(|corner| dot(n, *corner)).min().unwrap_or(1) - end;
        (n, end, wide)
    };
    let is_good = |(n, _, wide): &(P, i128, i128)| *wide > 0 && i128::from(gap).pow(2) * dot(*n, *n) <= wide * wide;
    let straight = (0..6).map(|n| [0, 1, 2].map(|axis| if n / 2 == axis { 1 - n % 2 * 2 } else { 0 }));
    let mut ways: Vec<P> = straight.collect();
    let is_pair = first[1] - first[0] < 2 && second[1] - second[0] < 2;
    if is_pair {
        // From each corner to each, and across the sides.
        let short = |n: P| {
            let most = n.iter().fold(1, |most: i64, x| most.max(x.abs()));
            n.map(|x| (x as f64 / most as f64 * f64::from(1 << 26)).round() as i64)
        };
        ways.extend(one.iter().flat_map(|p| other.iter().map(|q| short(sub(*q, *p)))));
        ways.extend((0..80).map(|n| chance.point(if n < 60 { 4 } else { 1 << 26 })));
    }
    if let Some((n, end, wide)) = ways.into_iter().map(plane).find(is_good) {
        // Now and then more than it is, or a little less.
        let by = if chance.one_in(300) { chance.between(-2, 2) } else { 0 };
        return Pairs::Apart { n, end: end + i128::from(chance.one_in(200)), wide: wide + i128::from(by) };
    }
    if is_pair {
        return Pairs::Apart { n: chance.point(3), end: chance.between(-9, 9).into(), wide: chance.between(-1, 9).into() };
    }
    let is_first = first[1] - first[0] >= second[1] - second[0];
    let [from, to] = if is_first { first } else { second };
    let middle = usize::midpoint(from, to);
    let halves = [[from, middle], [middle, to]].map(|half| if is_first { pairs(a, b, gap, half, second, chance) } else { pairs(a, b, gap, first, half, chance) });
    if is_first { Pairs::First(middle - from, Box::new(halves)) } else { Pairs::Second(middle - from, Box::new(halves)) }
}

fn walk(a: &Mesh, b: &Mesh, gap: i64, chance: &mut Chance) -> Vec<Walk> {
    let mut known: Vec<u32> = Vec::new();
    let mut steps = Vec::new();
    for (place, face) in a.faces.iter().enumerate() {
        if known.contains(&face[0]) {
            continue;
        }
        let near = |chance: &mut Chance| sub(a.corners[face[0] as usize], chance.point((gap / 2).min(1000)));
        let tries: Vec<(P, P)> = (0..12).map(|_| (near(chance), chance.point(4000))).collect();
        let (at, along) = tries.iter().copied().find(|(at, along)| b.winds(*along, *at).is_some()).unwrap_or(tries[0]);
        steps.push(Walk::Start { face: place, at, along });
        known.push(face[0]);
        while let Some(next) = a.faces.iter().position(|face| face.iter().any(|corner| known.contains(corner)) && !face.iter().all(|corner| known.contains(corner))) {
            steps.push(Walk::Go(next));
            known.extend(a.faces[next]);
        }
    }
    if chance.one_in(8) && !steps.is_empty() {
        let place = chance.below(steps.len() as u64) as usize;
        match chance.below(3) {
            0 => drop(steps.remove(place)),
            1 => steps.swap(0, place),
            _ => steps[place] = Walk::Go(chance.below(a.faces.len() as u64 + 2) as usize),
        }
    }
    steps
}

fn told(pairs: &Pairs) -> String {
    match pairs {
        Pairs::Apart { n, end, wide } => format!("a,{},{end},{wide}", listed(*n)),
        Pairs::First(at, halves) => format!("f,{at},{},{}", told(&halves[0]), told(&halves[1])),
        Pairs::Second(at, halves) => format!("s,{at},{},{}", told(&halves[0]), told(&halves[1])),
    }
}

fn stepped(walk: &[Walk]) -> String {
    let all: Vec<String> = walk.iter().map(|step| match step {
        Walk::Start { face, at, along } => format!("s,{face},{},{}", listed(*at), listed(*along)),
        Walk::Go(face) => format!("g,{face}"),
    }).collect();
    if all.is_empty() { "-".to_owned() } else { all.join(",") }
}

/// The largest gap for which the planes hold.
fn widest(pairs: &Pairs) -> i64 {
    match pairs {
        Pairs::Apart { n, wide, .. } => {
            let (n, mut gap) = (dot(*n, *n), (*wide as f64 / (dot(*n, *n) as f64).sqrt()) as i128);
            while gap > 0 && gap * gap * n > wide * wide {
                gap -= 1;
            }
            while n > 0 && gap < 1 << 31 && (gap + 1) * (gap + 1) * n <= wide * wide {
                gap += 1;
            }
            gap as i64
        }
        Pairs::First(_, halves) | Pairs::Second(_, halves) => widest(&halves[0]).min(widest(&halves[1])),
    }
}

/// One of the planes a tick off.
fn nudge(pairs: &mut Pairs, chance: &mut Chance) {
    match pairs {
        Pairs::Apart { end, wide, .. } => *if chance.one_in(2) { end } else { wide } += if chance.one_in(2) { 1 } else { -1 },
        Pairs::First(_, halves) | Pairs::Second(_, halves) => nudge(&mut halves[chance.below(2) as usize], chance),
    }
}

/// Two parts beside each other, one in the other, or in the same place.
fn gaps(trace: &mut Trace, chance: &mut Chance) {
    let room = || {
        let mut inner = block([-300; 3], [300; 3]);
        inner.faces.iter_mut().for_each(|face| face.swap(1, 2));
        joined(block([-500; 3], [500; 3]), inner)
    };
    let small = |chance: &mut Chance, most: i64| {
        let low = chance.point(most);
        block(low, low.map(|x| x + chance.between(20, 200)))
    };
    let scale = if chance.one_in(4) { 1 << 21 } else { 1 };
    let (mut a, mut b) = match chance.below(7) {
        5 => (block([-900; 3], [900; 3]), small(chance, 300)),
        6 => {
            let one = small(chance, 100);
            let corners = one.corners.iter().map(|[x, y, z]| [*x, *y, *z + 300]).collect();
            let other = Mesh { corners, faces: one.faces.clone() };
            (one, other)
        }
        0 => (small(chance, 300), small(chance, 300)),
        1 => (room(), small(chance, 150)),
        2 => (pipe(chance.between(3, 6) as usize, 400.0, 700.0, 500), pipe(chance.between(3, 6) as usize, 100.0, 250.0, 700)),
        3 => (small(chance, 500), pipe(4, 200.0, 400.0, 300)),
        _ => (joined(small(chance, 100), block([700; 3], [900; 3])), small(chance, 400)),
    };
    for mesh in [&mut a, &mut b] {
        // On a slant, so that no side is along an axis.
        if chance.one_in(2) {
            mesh.corners.iter_mut().for_each(|[x, y, z]| (*x, *y, *z) = (*x + *y / 3, *y - *z / 4, *z + *x / 5));
        }
        if chance.one_in(12) {
            let place = chance.below(mesh.faces.len() as u64) as usize;
            if chance.one_in(2) { mesh.faces[place].swap(1, 2) } else { mesh.faces.swap_remove(place); }
        }
        mesh.corners.iter_mut().for_each(|corner| *corner = corner.map(|x| x * scale));
    }
    if chance.one_in(2) {
        std::mem::swap(&mut a, &mut b);
    }
    trace.mesh(&a);
    let faces = b.faces.iter().flatten().map(|corner| i64::from(*corner));
    writeln!(trace.asked, "O {} {}", listed(b.corners.iter().flatten().copied()), listed(faces)).expect("a string can be written to");
    let gap = [chance.between(1, 5), chance.between(1, 60), chance.between(1, 300), -1, 0][if chance.one_in(20) { 3 + chance.below(2) as usize } else { chance.below(3) as usize }] * scale;
    let mut planes = pairs(&a, &b, gap, [0, a.faces.len()], [0, b.faces.len()], chance);
    let (mut over, under) = (walk(&a, &b, gap, chance), walk(&b, &a, gap, chance));
    let ask = |trace: &mut Trace, gap: i64, planes: &Pairs, over: &[Walk], under: &[Walk]| {
        let is_kept = a.is_closed() && b.is_closed() && keeps(&a, &b, gap, planes, over, under);
        trace.ask(&format!("G {gap} {} {} {}", told(planes), stepped(over), stepped(under)), yes(is_kept));
    };
    ask(trace, gap, &planes, &over, &under);
    // At the edge of what the planes show, and a tick beyond it.
    let most = widest(&planes);
    ask(trace, most, &planes, &over, &under);
    ask(trace, most + 1, &planes, &over, &under);
    // A start as far off as the gap is, where nothing else tells it apart.
    if let Some(Walk::Start { face, at, along }) = over.first() {
        let mut at = *at;
        let corner = a.corners[a.faces[*face][0] as usize];
        at = [corner[0], corner[1], if at[2] < corner[2] { corner[2] - most } else { corner[2] + most }];
        let start = Walk::Start { face: *face, at, along: *along };
        let first = std::mem::replace(&mut over[0], start);
        ask(trace, most, &planes, &over, &under);
        over[0] = first;
    }
    nudge(&mut planes, chance);
    ask(trace, gap, &planes, &over, &under);
    for _ in 0..8 {
        let whole = [WHOLE - 1, 7, 0][if chance.one_in(12) { 2 } else { chance.below(2) as usize }];
        let spot = |mesh: &Mesh, chance: &mut Chance| {
            let s = chance.between(0, whole);
            let least = if chance.one_in(20) { -1 } else { 0 };
            let t = chance.between(least, whole - s);
            let faces = mesh.faces.len() as u64 + u64::from(chance.one_in(20));
            Spot { face: chance.below(faces) as usize, shares: [s, t, whole - s - t + i64::from(chance.one_in(20))] }
        };
        let (p, q) = (spot(&a, chance), spot(&b, chance));
        let far = gap * [1, 20][chance.below(2) as usize];
        let far = if chance.one_in(3) { 300 * scale } else { far.min(1 << 31) };
        let (p, q) = if chance.one_in(4) { (p, Spot { face: p.face, ..p }) } else { (p, q) };
        let written = |spot: Spot| format!("{},{}", spot.face, listed(spot.shares));
        trace.ask(&format!("T {far} {} {}", written(p), written(q)), yes(is_tight(&a, &b, far, p, q)));
        // Somewhere about the middle of a corner of the one and one of the other.
        let some = |mesh: &Mesh, chance: &mut Chance| mesh.corners[chance.below(mesh.corners.len() as u64) as usize];
        let four = [some(&a, chance), some(&a, chance), some(&b, chance), some(&b, chance)];
        let at = [0, 1, 2].map(|axis| four.iter().map(|corner| corner[axis]).sum::<i64>() / 4 + chance.between(-9, 9));
        let along = chance.point(4000);
        trace.ask(&format!("X {gap} {} {}", listed(at), listed(along)), yes(is_shared(&a, &b, gap, at, along)));
    }
}

fn main() {
    let corpus = concat!(env!("CARGO_MANIFEST_DIR"), "/../specs/geometry/corpus");
    let mut trace = Trace::default();
    let mut chance = Chance(20_261_230);
    for _ in 0..150 {
        let mesh = made(&mut chance);
        trace.mesh(&mesh);
        for _ in 0..6 {
            let far = if chance.one_in(2) { 3 } else { 4000 };
            let (d, p) = (chance.point(far), chance.point(9));
            trace.ask(&format!("N {} {}", listed(d), listed(p)), mesh.winds(d, p).map_or("none".to_owned(), |winds| winds.to_string()));
        }
        for _ in 0..3 {
            regions(&mut trace, &mesh, &mut chance);
        }
    }
    for _ in 0..120 {
        walls(&mut trace, &mut chance);
    }
    for _ in 0..110 {
        gaps(&mut trace, &mut chance);
    }
    for _ in 0..150 {
        spared(&mut trace, &mut chance);
        cored(&mut trace, &mut chance);
    }
    let (asked, expected) = (format!("{corpus}/triangles.trace"), format!("{corpus}/triangles.expected"));
    if std::env::args().any(|word| word == "--write") {
        std::fs::write(&asked, &trace.asked).expect("the corpus can be written");
        println!("{} questions written", trace.answered.len());
        return;
    }
    let read = |path: &str| std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    assert!(read(&asked) == trace.asked, "the questions have changed: run this with --write, then have Lean answer them");
    let lean = read(&expected);
    let lean: Vec<&str> = lean.lines().collect();
    let differ: Vec<_> = trace.answered.iter().zip(&lean).enumerate().filter(|(_, (rust, lean))| rust != *lean).collect();
    let asked: Vec<&str> = trace.asked.lines().filter(|line| !line.starts_with("M ") && !line.starts_with("O ")).collect();
    for (at, (rust, lean)) in differ.iter().take(20) {
        println!("answer {}: here {rust}, in Lean {lean}: {}", at + 1, asked[*at].chars().take(200).collect::<String>());
    }
    println!("{} answers, {} of them different from Lean's", trace.answered.len(), differ.len());
    for kind in ["C", "V", "N", "I", "W", "S free", "S full", "exact free", "exact full", "G", "T", "X", "ring"] {
        let of = || asked.iter().zip(&trace.answered).filter(|(line, _)| line.starts_with(kind)).map(|(_, answer)| answer);
        println!("{kind}: {} asked, {} times yes, {} times no", of().count(), of().filter(|a| *a == "yes").count(), of().filter(|a| *a == "no").count());
    }
    // Questions that all have one answer would compare nothing.
    let is_varied = ["C", "W", "S free", "S full", "exact free", "exact full", "G", "T", "X", "ring"]
        .iter()
        .all(|kind| ["yes", "no"].iter().all(|told| asked.iter().zip(&trace.answered).any(|(line, answer)| line.starts_with(kind) && answer == told)));
    assert!(is_varied, "some kind of question has only one answer");
    // How much of a mesh is read, or nothing of it could be.
    let read: Vec<_> = asked.iter().zip(&trace.answered).filter(|(line, _)| line.starts_with("reads")).map(|(_, answer)| answer).collect();
    let (none, bare) = (read.iter().filter(|a| *a == &"none").count(), read.iter().filter(|a| a.ends_with(" -")).count());
    println!("reads: {} asked, {none} without an answer, {bare} without a triangle in the region", read.len());
    std::process::exit(i32::from(!differ.is_empty() || trace.answered.len() != lean.len()));
}
