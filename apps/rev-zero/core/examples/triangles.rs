//! Compares the checker of claims about triangles with the one that is proved: the same questions, answered here and by Lean.
//!
//! `cargo run --release --example triangles` asks made-up questions about made-up meshes, and fails when an answer differs from
//! `specs/geometry/corpus/triangles.expected`, which `PromisesOracle.lean` gave. With `--write` it writes the questions anew,
//! after which `node tools/formal/src/cli.ts update apps/rev-zero` has Lean answer them.

// The checker's own source, as the app has it.
#[allow(dead_code)]
#[path = "../src/claims/triangles.rs"]
mod triangles;

use std::fmt::Write as _;

use triangles::{Evidence, Mesh, P, Zone, shows};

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
        if chance.one_in(2) { mesh.faces[place].swap(1, 2) } else { drop(mesh.faces.swap_remove(place)) }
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
fn planes(mesh: &Mesh, zone: &Zone, chance: &mut Chance) -> Vec<P> {
    let mut found: Vec<P> = Vec::new();
    for face in &mesh.faces {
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
    let evidence = Evidence { planes: planes(mesh, &zone, chance), rays: vec![(p, chance.point(4000))], half: 0 };
    shown(trace, mesh, &zone, None, &evidence);
}

fn shown(trace: &mut Trace, mesh: &Mesh, zone: &Zone, hole: Option<i64>, evidence: &Evidence) {
    for is_full in [true, false] {
        let question = format!(
            "S {} {} {} {} {} {}",
            if is_full { "full" } else { "free" },
            written(zone),
            hole.map_or("-".to_owned(), |hole| hole.to_string()),
            listed(evidence.planes.iter().flatten().copied()),
            listed(evidence.rays.iter().flat_map(|(at, along)| at.iter().chain(along).copied())),
            evidence.half
        );
        trace.ask(&question, yes(mesh.is_closed() && shows(mesh, zone, hole, is_full, evidence)));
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
    let zone = Zone { round, lo: [0; 3], hi: turned([0, 0, 600 * big]), r };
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
    let evidence = Evidence { planes: planes(&mesh, &zone, chance), rays, half };
    shown(trace, &mesh, &zone, Some(hole), &evidence);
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
    let asked: Vec<&str> = trace.asked.lines().filter(|line| !line.starts_with("M ")).collect();
    for (at, (rust, lean)) in differ.iter().take(20) {
        println!("answer {}: here {rust}, in Lean {lean}: {}", at + 1, asked[*at].chars().take(200).collect::<String>());
    }
    println!("{} answers, {} of them different from Lean's", trace.answered.len(), differ.len());
    for kind in ["C", "N", "I", "W", "S free", "S full"] {
        let of = || asked.iter().zip(&trace.answered).filter(|(line, _)| line.starts_with(kind)).map(|(_, answer)| answer);
        println!("{kind}: {} asked, {} times yes, {} times no", of().count(), of().filter(|a| *a == "yes").count(), of().filter(|a| *a == "no").count());
    }
    std::process::exit(i32::from(!differ.is_empty() || trace.answered.len() != lean.len()));
}
