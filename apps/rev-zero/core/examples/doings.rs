//! Compares the checker of claims about motion and making with the one that is proved: the same questions, answered here and by
//! Lean. What it asks is what the app's own search finds about made-up parts, and the same with something changed.
//!
//! `cargo run --release --example doings` fails when an answer differs from `specs/geometry/corpus/doings.expected`, which
//! `PromisesOracle.lean` gave. With `--write` it writes the questions anew, after which
//! `node tools/formal/src/cli.ts update apps/rev-zero` has Lean answer them.

// The checker's own source and that of the search, as the app has them.
#![allow(dead_code)]
#[path = "../src/claims/gap.rs"]
mod gap;
#[path = "../src/claims/made.rs"]
mod made;
#[path = "../src/claims/making.rs"]
mod making;
#[path = "../src/claims/moving.rs"]
mod moving;
#[path = "../src/claims/near.rs"]
mod near;
#[path = "../src/claims/space.rs"]
mod space;
#[path = "../src/claims/triangles.rs"]
mod triangles;
#[path = "../src/claims/ways.rs"]
mod ways;

use std::fmt::Write as _;

use gap::{Pairs, Spot, WHOLE, Walk};
use kernel::Stop;
use made::{Sought, Standing, seek_steps, seek_walls};
use making::{Print, Square, Steps, Walls, is_thick, is_thin};
use moving::{Moved, Path, gone_after, halves, seek};
use near::Tree;
use triangles::{Mesh, P, Zone, dot};
use ways::{Half, Way, is_bump, is_gone, is_hinge_free, is_slide_free};

/// Nothing stops the search here.
mod kernel {
    pub struct Stop;
    impl Stop {
        pub fn check(&self) -> Result<(), ()> {
            Ok(())
        }
    }
}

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

fn told(pairs: &Pairs) -> String {
    match pairs {
        Pairs::Apart { n, end, wide } => format!("a,{},{end},{wide}", listed(*n)),
        Pairs::First(at, halves) => format!("f,{at},{},{}", told(&halves[0]), told(&halves[1])),
        Pairs::Second(at, halves) => format!("s,{at},{},{}", told(&halves[0]), told(&halves[1])),
    }
}

fn wall(walls: &Walls) -> String {
    match walls {
        Walls::Apart { n, end, wide } => format!("a,{},{end},{wide}", listed(*n)),
        Walls::Turned => "t".to_owned(),
        Walls::Aside { n, end } => format!("o,{},{end}", listed(*n)),
        Walls::First(at, halves) => format!("f,{at},{},{}", wall(&halves[0]), wall(&halves[1])),
        Walls::Second(at, halves) => format!("s,{at},{},{}", wall(&halves[0]), wall(&halves[1])),
    }
}

fn stepped(walk: &[Walk]) -> String {
    let all: Vec<String> = walk
        .iter()
        .map(|step| match step {
            Walk::Start { face, at, along } => format!("s,{face},{},{}", listed(*at), listed(*along)),
            Walk::Go(face) => format!("g,{face}"),
        })
        .collect();
    if all.is_empty() { "-".to_owned() } else { all.join(",") }
}

fn spotted(spot: Spot) -> String {
    format!("{},{}", spot.face, listed(spot.shares))
}

impl Trace {
    fn ask(&mut self, question: &str, is_so: bool) {
        self.asked.push_str(question);
        self.asked.push('\n');
        self.answered.push(if is_so { "yes" } else { "no" }.to_owned());
    }

    fn mesh(&mut self, name: char, mesh: &Mesh) {
        let faces = mesh.faces.iter().flatten().map(|corner| i64::from(*corner));
        writeln!(self.asked, "{name} {} {}", listed(mesh.corners.iter().flatten().copied()), listed(faces)).expect("a string can be written to");
    }
}

/// A shape turned about the z axis, from rings of a radius and a height, or an upright with this outline when it has few sides.
fn turned(rings: &[(f64, f64)], sides: usize) -> Mesh {
    let mut corners: Vec<P> = vec![[0, 0, rings[0].1 as i64], [0, 0, rings[rings.len() - 1].1 as i64]];
    for (r, z) in rings {
        corners.extend((0..sides).map(|n| {
            let (sin, cos) = (std::f64::consts::TAU * (n as f64 + 0.3) / sides as f64).sin_cos();
            [(r * cos).round() as i64, (r * sin).round() as i64, *z as i64]
        }));
    }
    let at = |ring: usize, n: usize| (2 + ring * sides + n % sides) as u32;
    let mut faces = Vec::new();
    for n in 0..sides {
        faces.push([0, at(0, n + 1), at(0, n)]);
        faces.push([1, at(rings.len() - 1, n), at(rings.len() - 1, n + 1)]);
        for ring in 0..rings.len() - 1 {
            faces.push([at(ring, n), at(ring, n + 1), at(ring + 1, n)]);
            faces.push([at(ring, n + 1), at(ring + 1, n + 1), at(ring + 1, n)]);
        }
    }
    Mesh { corners, faces }
}

fn block(low: P, high: P) -> Mesh {
    let corners = (0..8).map(|n| [0, 1, 2].map(|axis| if n >> axis & 1 == 1 { high[axis] } else { low[axis] })).collect();
    let faces = vec![
        [0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4],
        [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5],
    ];
    Mesh { corners, faces }
}

fn joined(mut a: Mesh, b: Mesh) -> Mesh {
    let start = a.corners.len() as u32;
    a.corners.extend(b.corners);
    a.faces.extend(b.faces.into_iter().map(|face| face.map(|corner| corner + start)));
    a
}

/// A ring about the z axis.
fn ring(inner: f64, outer: f64, low: i64, high: i64, sides: usize) -> Mesh {
    let rings = [(inner, low), (outer, low), (outer, high), (inner, high)];
    let mut corners = Vec::new();
    for (r, z) in rings {
        corners.extend((0..sides).map(|n| {
            let (sin, cos) = (std::f64::consts::TAU * n as f64 / sides as f64).sin_cos();
            [(r * cos).round() as i64, (r * sin).round() as i64, z]
        }));
    }
    let at = |ring: usize, n: usize| (ring % 4 * sides + n % sides) as u32;
    let faces = (0..4).flat_map(|r| (0..sides).flat_map(move |n| [[at(r, n), at(r, n + 1), at(r + 1, n)], [at(r, n + 1), at(r + 1, n + 1), at(r + 1, n)]]));
    Mesh { corners, faces: faces.collect() }
}

fn scaled(mut mesh: Mesh, by: i64) -> Mesh {
    mesh.corners.iter_mut().flatten().for_each(|x| *x *= by);
    mesh
}

/// One of the planes a tick off.
fn nudge(pairs: &mut Pairs, chance: &mut Chance) {
    match pairs {
        Pairs::Apart { end, wide, .. } => *if chance.one_in(2) { end } else { wide } += if chance.one_in(2) { 1 } else { -1 },
        Pairs::First(_, halves) | Pairs::Second(_, halves) => nudge(&mut halves[chance.below(2) as usize], chance),
    }
}

fn nudge_wall(walls: &mut Walls, chance: &mut Chance) {
    match walls {
        Walls::Apart { end, wide, .. } => *if chance.one_in(2) { end } else { wide } += if chance.one_in(2) { 1 } else { -1 },
        Walls::Aside { n, end } => match chance.below(3) {
            0 => *end += 1,
            1 => *end -= 1,
            _ => *n = n.map(|x| -x),
        },
        Walls::Turned => *walls = Walls::Aside { n: [0, 0, 1], end: 0 },
        Walls::First(_, halves) | Walls::Second(_, halves) => nudge_wall(&mut halves[chance.below(2) as usize], chance),
    }
}

struct Moving<'a> {
    a: &'a Mesh,
    b: &'a Mesh,
    path: Path,
}

impl Moving<'_> {
    fn ask(&self, trace: &mut Trace, gap: i64, halves: &[Half], steps: &[i64], way: &Way) {
        let is_closed = self.a.is_closed() && self.b.is_closed();
        let planes: Vec<String> = way.planes.iter().map(told).collect();
        let evidence = format!("{} {} {}", if planes.is_empty() { "-".to_owned() } else { planes.join(";") }, stepped(&way.over), stepped(&way.under));
        match self.path {
            Path::Turn { back, .. } => {
                let about = [0, 0, if back { -1 } else { 1 }];
                let last = halves.last().copied().unwrap_or([1, 0]);
                trace.ask(
                    &format!("H {gap} {} 0,0,0 {} {} {evidence}", listed(about), listed(last), listed(halves.iter().flatten().copied())),
                    is_closed && is_hinge_free(self.a, self.b, gap, about, [0; 3], halves, way),
                );
            }
            Path::Slide { step, .. } => {
                let last = steps.last().copied().unwrap_or(0);
                trace.ask(
                    &format!("L {gap} {} {last} {} {evidence}", listed(step), listed(steps.iter().copied())),
                    is_closed && is_slide_free(self.a, self.b, gap, step, steps, way),
                );
            }
        }
    }
}

/// One part over another, which are parted by the same plane wherever the upper one turns, with stops of all kinds. And one
/// that is within the other, which a look at the skins alone would let pass.
fn stacked(trace: &mut Trace, chance: &mut Chance) {
    let is_within = chance.one_in(3);
    let low = if is_within { block([-900; 3], [900; 3]) } else { block([-90, -80, -50], [70, 60, 0]) };
    let (a, b) = (low, turned(&[(50.0, 40.0), (30.0, 90.0)], 4));
    trace.mesh('M', &a);
    trace.mesh('O', &b);
    let around = [[1, 1], [1, 2], [0, 1], [-1, 2], [-1, 1], [-3, 1], [-1, 0], [-2, -1], [-1, -1], [0, -1], [1, -1], [1, 0], [5, 0]];
    let count = 1 + chance.below(4) as usize;
    let mut at = 0_usize;
    let stops: Vec<Half> = (0..count)
        .map(|_| {
            at = if chance.one_in(5) { at.saturating_sub(1) } else { at + chance.below(4) as usize };
            around[at % around.len()]
        })
        .collect();
    let gap = chance.between(20, 41);
    let mut mark = 0;
    let steps: Vec<i64> = (0..count).map(|_| (mark += chance.between(-1, 9), mark).1).collect();
    let far = turned(&[(50.0, 5040.0), (30.0, 5090.0)], 4);
    let Ok(under) = near::walk(&far, &a, gap) else { return };
    // The rays of the part far above, set to where it is.
    let under: Vec<Walk> = under
        .into_iter()
        .map(|step| match step {
            Walk::Start { face, at, along } => Walk::Start { face, at: [at[0], at[1], at[2] - 5000], along },
            go @ Walk::Go(_) => go,
        })
        .collect();
    let Ok(over) = near::walk(&a, &b, gap) else { return };
    let plane = || if is_within { apart_all(&a, &b, gap) } else { Pairs::Apart { n: [0, 0, 1], end: 0, wide: 40 } };
    let way = Way { planes: (0..count).map(|_| plane()).collect(), over, under };
    let turn = Moving { a: &a, b: &b, path: Path::Turn { angle: 1.0, back: false } };
    turn.ask(trace, gap, &stops, &[], &way);
    let slide = Moving { a: &a, b: &b, path: Path::Slide { step: [chance.between(-3, 3), 1, 0], count: 9 } };
    slide.ask(trace, gap, &[], &steps, &way);
}

/// Each side of a block apart from the whole of what is within it.
fn apart_all(a: &Mesh, b: &Mesh, gap: i64) -> Pairs {
    let inner = |n: P| b.faces.iter().flat_map(|face| b.corners_of(*face)).map(|corner| dot(n, corner)).min().unwrap_or(0);
    let mut all: Option<Pairs> = None;
    for face in a.faces.iter().rev() {
        let n = making::out(a, *face).unwrap_or_default().map(|x| -x.signum());
        let end = dot(n, a.corners[face[0] as usize]);
        // Wide enough for all it turns through.
        let own = Pairs::Apart { n, end, wide: (inner(n) - end).min(i128::from(gap) * 2) };
        all = Some(match all {
            None => own,
            Some(rest) => Pairs::First(1, Box::new([own, rest])),
        });
    }
    all.unwrap_or(Pairs::Apart { n: [0; 3], end: 0, wide: 0 })
}

/// Corners of two parts in a pose of small numbers, where a tick more or less tells.
fn corners(trace: &mut Trace, chance: &mut Chance) {
    let mut some = |most: i64| -> P { [0; 3].map(|_| chance.between(-most, most)) };
    let (a, b) = (Mesh { corners: vec![some(20), some(20), some(20)], faces: vec![[0, 1, 2]] }, Mesh { corners: vec![some(20), some(20), some(20)], faces: vec![[2, 0, 1]] });
    let (q, r, middle, e) = (some(3), some(3), some(5), some(9));
    let q = [r[0], q[0], q[1], q[2]];
    trace.mesh('M', &a);
    trace.mesh('O', &b);
    for _ in 0..12 {
        let shares = |chance: &mut Chance| [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [1, 1, 1]][chance.below(5) as usize];
        let (p, r) = (Spot { face: 0, shares: shares(chance) }, Spot { face: 0, shares: shares(chance) });
        let gap = chance.between(1, 45);
        for gap in [gap, gap + 1, gap + 2] {
            trace.ask(&format!("bump {gap} {} {} {} {} {}", listed(q), listed(middle), listed(e), spotted(p), spotted(r)), is_bump(&a, &b, gap, q, middle, e, p, r));
        }
    }
}

/// Two triangles by themselves, and any plane between them or not quite.
fn asides(trace: &mut Trace, chance: &mut Chance) {
    let flat = chance.between(5, 30);
    let mut some = |low: i64| -> P { [chance.between(-20, 20), chance.between(-20, 20), chance.between(low, low + 6)] };
    let mesh = Mesh { corners: vec![some(flat), some(flat), some(flat), some(0), some(0), some(0)], faces: vec![[0, 1, 2], [3, 4, 5]] };
    trace.mesh('M', &mesh);
    for _ in 0..12 {
        let n: P = [chance.between(-3, 3), chance.between(-3, 3), [-3, 3, chance.between(-3, 3)][chance.below(3) as usize]];
        let ends = |place: usize| mesh.corners_of(mesh.faces[place]).map(|corner| dot(n, corner));
        let part = |chance: &mut Chance, from: usize, to: usize| {
            let end = if chance.one_in(2) { ends(from).into_iter().max() } else { ends(to).into_iter().min() }.unwrap_or(0) + i128::from(chance.one_in(4));
            Walls::Aside { n, end }
        };
        let walls = if chance.one_in(2) {
            let halves = [Walls::Second(1, Box::new([Walls::Turned, part(chance, 0, 1)])), Walls::Turned];
            Walls::First(1, Box::new(halves))
        } else {
            let halves = [Walls::Turned, Walls::Second(1, Box::new([part(chance, 1, 0), Walls::Turned]))];
            Walls::First(1, Box::new(halves))
        };
        let square = [Square { num: 3, den: 4 }, Square { num: 1, den: 2 }, Square { num: 1, den: 1 }, Square { num: 5, den: 8 }][chance.below(4) as usize];
        let least = chance.between(20, 60);
        trace.ask(&format!("thick {},{} {least} {}", square.num, square.den, wall(&walls)), is_thick(&mesh, square, least, &walls));
    }
}

/// A part that turns or slides, beside or in another.
fn moves(trace: &mut Trace, chance: &mut Chance) {
    let scale = if chance.one_in(4) { 1 << 17 } else { chance.between(1, 9) };
    let sides = chance.between(3, 7) as usize;
    let (a, b) = match chance.below(4) {
        // An axle in a ring, with an arm that a post may stop.
        0 => {
            let axle = joined(turned(&[(300.0, -500.0), (300.0, 700.0)], sides), block([-60, 350, 750], [60, 1500, 850]));
            let post = block([chance.between(-1300, 1300), 900, 600], [1400, 1100, 1000]);
            (joined(ring(700.0, 900.0, -200, 200, sides), post), axle)
        }
        // A door beside a wall.
        1 => (block([200, -900, 0], [300, 900, 100]), block([-100, -40, 0], [-20, chance.between(100, 900), 90])),
        // Something small in a box that is open at the top.
        2 => {
            let floor = block([-500, -500, -100], [500, 500, 0]);
            let sides = joined(block([-600, -500, 5], [-500, 500, 600]), block([500, -500, 5], [600, 500, 600]));
            let low = [chance.between(-450, 0), chance.between(-450, 0), 40];
            (joined(floor, sides), block(low, [low[0] + chance.between(100, 460), low[1] + 200, 300]))
        }
        _ => (turned(&[(400.0, 0.0), (100.0, 600.0)], sides), turned(&[(500.0, 700.0), (300.0, 900.0)], 4)),
    };
    let (mut a, mut b) = (scaled(a, scale), scaled(b, scale));
    if chance.one_in(12) {
        a.faces.swap_remove(0);
    }
    if chance.one_in(12) {
        b.faces[0].swap(1, 2);
    }
    let gap = chance.between(1, 25) * scale;
    let path = if chance.one_in(2) {
        Path::Turn { angle: chance.between(5, 359) as f64 / 180.0 * std::f64::consts::PI, back: chance.one_in(2) }
    } else {
        let step = [[0, 0, 1], [0, 1, 0], [-1, 0, 0], [3, -2, 5], [0, 1000, 71]][chance.below(5) as usize];
        Path::Slide { step, count: (chance.between(50, 2000) * scale / step.iter().map(|x| x.abs()).max().unwrap_or(1)).max(2) }
    };
    let (a, b) = (Tree::new(a), Tree::new(b));
    trace.mesh('M', &a.mesh);
    trace.mesh('O', &b.mesh);
    let way = Moving { a: &a.mesh, b: &b.mesh, path };
    let found = seek(&a, &b, gap, path, 20_000_000, &Stop, &mut 0).expect("it is small");
    match found {
        Ok((mut stops, mut shown)) => {
            let turns = |stops: &[i64]| if let Path::Turn { angle, .. } = path { halves(angle, stops) } else { Vec::new() };
            way.ask(trace, gap, &turns(&stops), &stops, &shown);
            way.ask(trace, gap * 2, &turns(&stops), &stops, &shown);
            let place = chance.below(shown.planes.len() as u64) as usize;
            match chance.below(6) {
                0 => stops.reverse(),
                1 => drop(shown.planes.pop()),
                2 => drop(shown.over.pop()),
                3 => drop(stops.remove(chance.below(stops.len() as u64) as usize)),
                _ => nudge(&mut shown.planes[place], chance),
            }
            way.ask(trace, gap, &turns(&stops), &stops, &shown);
            // A stop twice, and there and back.
            if let (Some(stop), Some(Pairs::Apart { n, end, wide })) = (stops.last().copied(), shown.planes.last()) {
                shown.planes.push(Pairs::Apart { n: *n, end: *end, wide: *wide });
                stops.push(stop);
                way.ask(trace, gap, &turns(&stops), &stops, &shown);
            }
            if let Some(planes) = shown.planes.first_mut() {
                nudge(planes, chance);
                way.ask(trace, gap, &turns(&stops), &stops, &shown);
            }
        }
        Err(Moved::Bump { bump: Some(bump), close, .. }) => {
            let [p, r] = bump.spots;
            let half = Spot { shares: r.shares.map(|share| share / 2), ..r };
            let is_so = is_bump(&a.mesh, &b.mesh, gap, bump.q, [0; 3], bump.e, p, half);
            trace.ask(&format!("bump {gap} {} 0,0,0 {} {} {}", listed(bump.q), listed(bump.e), spotted(p), spotted(half)), is_so);
            for gap in [gap, close as i64 + 2, close as i64, close as i64 - 1, chance.between(1, 900) * scale] {
                for q in [bump.q, bump.q.map(|x| -x), [bump.q[0], 0, 0, bump.q[3] / 2], [0; 4]] {
                    let is_so = is_bump(&a.mesh, &b.mesh, gap, q, [0; 3], bump.e, p, r) && gap > 0;
                    if gap > 0 {
                        trace.ask(&format!("bump {gap} {} 0,0,0 {} {} {}", listed(q), listed(bump.e), spotted(p), spotted(r)), is_so);
                    }
                }
            }
        }
        Err(_) => {}
    }
    // Once out, always out.
    let step = [[0, 0, 1], [1, 0, 0], [2, -3, 7]][chance.below(3) as usize];
    if let Some(count) = gone_after(&a.mesh, &b.mesh, gap, step) {
        let far = |mesh: &Mesh| mesh.faces.iter().flat_map(|face| mesh.corners_of(*face)).map(|corner| dot(step, corner)).collect::<Vec<_>>();
        let end = far(&a.mesh).into_iter().max().unwrap_or(0);
        let from = far(&b.mesh).into_iter().min().unwrap_or(0);
        for count in [count, count - 1, count / 2] {
            let at = step.map(|x| x * count);
            for (on, by) in [(step, 0), (step, 1), (step.map(|x| -x), 0), ([0; 3], -1)] {
                let wide = from + dot(step, at) - end + by;
                let is_so = a.mesh.is_closed() && b.mesh.is_closed() && is_gone(&a.mesh, &b.mesh, gap, at, on, step, end, wide);
                trace.ask(&format!("gone {gap} {} {} {} {end} {wide}", listed(at), listed(on), listed(step)), is_so);
            }
        }
    }
}

fn walls(trace: &mut Trace, chance: &mut Chance) {
    let scale = if chance.one_in(4) { 1 << 19 } else { chance.between(1, 30) };
    let sides = chance.between(3, 8) as usize;
    let mesh = match chance.below(5) {
        0 => block([0; 3], [900, chance.between(50, 900), chance.between(20, 300)]),
        1 => ring(chance.between(500, 850) as f64, 900.0, 0, chance.between(50, 400), sides),
        2 => turned(&[(chance.between(50, 900) as f64, 0.0), (chance.between(50, 900) as f64, chance.between(50, 500) as f64)], sides),
        // A step, whose two levels are beside each other.
        3 => {
            let (x, z) = (chance.between(20, 200), chance.between(60, 200));
            let high = z + chance.between(30, 200);
            let outline = [[-500, 0], [0, 0], [0, high - 100], [500, high - 100], [500, high + 200], [-x, high + 200], [-x, z], [-500, z]];
            let corners = [0, 400].iter().flat_map(|y| outline.map(|[a, b]| [a, *y, b])).collect();
            let cap = [[0, 1, 7], [1, 6, 7], [1, 2, 6], [2, 5, 6], [2, 3, 5], [3, 4, 5]];
            let mut faces: Vec<[u32; 3]> = cap.to_vec();
            faces.extend(cap.map(|[a, b, c]| [a + 8, c + 8, b + 8]));
            faces.extend((0..8).flat_map(|n: u32| [[n, n + 8, (n + 1) % 8], [(n + 1) % 8, n + 8, (n + 1) % 8 + 8]]));
            Mesh { corners, faces }
        }
        _ => joined(block([0; 3], [300; 3]), block([300 + chance.between(1, 90), 0, 0], [700, 300, 300])),
    };
    let mut mesh = scaled(mesh, scale);
    if chance.one_in(3) {
        mesh.corners.iter_mut().for_each(|[x, y, z]| (*x, *y, *z) = (*x + *y / 3, *y - *z / 4, *z + *x / 5));
    }
    let tree = Tree::new(mesh);
    let mesh = &tree.mesh;
    trace.mesh('M', mesh);
    let square = Square { num: [3, 7, 5][chance.below(3) as usize], den: [4, 8, 8][chance.below(3) as usize] };
    let square = if square.num > square.den || 2 * square.num <= square.den { Square { num: 3, den: 4 } } else { square };
    for _ in 0..3 {
        let least = chance.between(10, 400) * scale;
        let is_closed = mesh.is_closed();
        let show = |trace: &mut Trace, least: i64, walls: &Walls| {
            // Lean asks nothing about whether it is closed here, for this is about the skin.
            trace.ask(&format!("thick {},{} {least} {}", square.num, square.den, wall(walls)), is_thick(mesh, square, least, walls));
        };
        match seek_walls(&tree, square, least, &Stop, &mut 0).expect("it is small") {
            Sought::Walls(mut walls) => {
                show(trace, least, &walls);
                show(trace, least + least / 2, &walls);
                nudge_wall(&mut walls, chance);
                show(trace, least, &walls);
            }
            Sought::Thin(off, p, q) => {
                let q_other = Spot { shares: [WHOLE / 4, WHOLE / 4, WHOLE / 2], ..q };
                let q_half = Spot { shares: q.shares.map(|share| share / 2), ..q };
                for (least, p, q) in [(least, p, q), (least, p, q_half), (off as i64 + 2, p, q), (off as i64 - 1, p, q), (least, q, p), (least, p, p), (least, p, q_other)] {
                    if least >= 0 {
                        trace.ask(&format!("thin {},{} {least} {} {}", square.num, square.den, spotted(p), spotted(q)), is_thin(mesh, square, least, p, q));
                    }
                }
            }
            Sought::Open(_) => assert!(is_closed, "every one of these is closed"),
        }
    }
}

fn prints(trace: &mut Trace, chance: &mut Chance) {
    let scale = if chance.one_in(4) { 1 << 19 } else { chance.between(3, 30) };
    let sides = chance.between(3, 9) as usize;
    let mut size = |low: i64, high: i64| chance.between(low, high) as f64;
    let mesh = match size(0, 3) as i64 {
        0 => {
            let mut z = 0.0;
            let rings: Vec<(f64, f64)> = (0..4)
                .map(|_| {
                    let ring = (size(60, 700), z);
                    z += size(20, 500);
                    ring
                })
                .collect();
            turned(&rings, sides)
        }
        1 => joined(block([0; 3], [300, 300, 500]), block([400, 0, size(0, 40) as i64], [500, 300, 300])),
        2 => ring(300.0, 500.0, 0, size(100, 400) as i64, sides),
        _ => joined(turned(&[(200.0, 0.0), (200.0, 900.0)], sides), turned(&[(20.0, size(0, 500)), (size(200, 700), 700.0), (20.0, 1100.0)], sides)),
    };
    let mut mesh = scaled(mesh, scale);
    if chance.one_in(3) {
        mesh.corners.iter_mut().for_each(|[x, y, z]| (*x, *y, *z) = (*x + *y / 3, *y - *z / 4, *z + *x / 5));
    }
    trace.mesh('M', &mesh);
    for _ in 0..3 {
        let up = [[0, 0, 1], [0, 0, 1], [0, 0, -1], [0, 1, 0], [1, -2, 3]][chance.below(5) as usize];
        let low = mesh.corners.iter().map(|corner| dot(up, *corner)).min().unwrap_or(0) as i64;
        let print = Print { up, bed: low + chance.between(0, 2) * scale, num: chance.between(100, 900), den: 1000 };
        let r = format!("{},{},{},{}", listed(print.up), print.bed, print.num, print.den);
        let show = |trace: &mut Trace, steps: &[Steps]| {
            let all = steps.iter().flatten().flat_map(|step| [step.face as i64, step.by[0], step.by[1], step.by[2]]);
            trace.ask(&format!("Q {r} {}", listed(all)), print.is_held(&mesh, steps));
        };
        match seek_steps(&mesh, &print, &Stop, &mut 0).expect("it is small") {
            Standing::Steps(mut steps) => {
                show(trace, &steps);
                let (face, side) = (chance.below(steps.len() as u64) as usize, chance.below(7) as usize);
                match chance.below(4) {
                    0 => drop(steps.pop()),
                    1 => steps[face][side].by[chance.below(3) as usize] += 1,
                    2 => steps[face][side].by = steps[face][side].by.map(|x| -x),
                    _ => steps[face][side].face = chance.below(steps.len() as u64 + 1) as usize,
                }
                show(trace, &steps);
            }
            Standing::Hangs(found) => {
                let mut ask = |spot: Spot, n: P, level: i128, ball: &Zone, planes: &[P]| {
                    let question = format!("Z {r} {} {} {level} {},{} {}", spotted(spot), listed(n), listed(ball.lo), ball.r, listed(planes.iter().flatten().copied()));
                    trace.ask(&question, print.is_hanging(&mesh, spot, n, level, ball, planes));
                };
                let (n, level, planes) = (found.n, found.level, &found.planes);
                let ball = Zone { r: found.ball.r, ..found.ball };
                ask(found.spot, n, level, &ball, planes);
                ask(found.spot, n, level + 1, &ball, planes);
                ask(found.spot, n.map(|x| -x), -level, &ball, planes);
                // The other way up, with planes that go with it.
                let over = mesh.faces.iter().map(|face| {
                    let corners = mesh.corners_of(*face);
                    let way = space::less(space::nearest(space::plain(ball.lo), corners.map(space::plain)), space::plain(ball.lo));
                    let most = way.iter().fold(1.0_f64, |most, x| most.max(x.abs()));
                    space::whole(way.map(|x| x / most * f64::from(1 << 26)))
                });
                let over: Vec<P> = over.collect();
                ask(found.spot, n.map(|x| -x), -level, &Zone { r: (ball.r / 50).max(2), ..found.ball }, &over);
                ask(found.spot, n, level, &Zone { r: ball.r * 3, ..found.ball }, planes);
                ask(found.spot, n, level, &ball, &planes[1..]);
                ask(Spot { shares: [WHOLE, 0, 0], ..found.spot }, n, level, &ball, planes);
            }
            Standing::Open(_) => {
                // Steps that lead nowhere.
                show(trace, &vec![Steps::default(); mesh.faces.len()]);
            }
        }
    }
}

fn main() {
    let corpus = concat!(env!("CARGO_MANIFEST_DIR"), "/../specs/geometry/corpus");
    let mut trace = Trace::default();
    let mut chance = Chance(20_261_231);
    for _ in 0..90 {
        moves(&mut trace, &mut chance);
    }
    for _ in 0..90 {
        stacked(&mut trace, &mut chance);
        corners(&mut trace, &mut chance);
        asides(&mut trace, &mut chance);
    }
    for _ in 0..70 {
        walls(&mut trace, &mut chance);
    }
    for _ in 0..80 {
        prints(&mut trace, &mut chance);
    }
    let asked: Vec<&str> = trace.asked.lines().filter(|line| !line.starts_with("M ") && !line.starts_with("O ")).collect();
    for kind in ["H", "L", "gone", "bump", "thick", "thin", "Q", "Z"] {
        let of = || asked.iter().zip(&trace.answered).filter(|(line, _)| line.starts_with(kind)).map(|(_, answer)| answer);
        println!("{kind}: {} asked, {} times yes, {} times no", of().count(), of().filter(|a| *a == "yes").count(), of().filter(|a| *a == "no").count());
    }
    let (to_ask, expected) = (format!("{corpus}/doings.trace"), format!("{corpus}/doings.expected"));
    if std::env::args().any(|word| word == "--write") {
        std::fs::write(&to_ask, &trace.asked).expect("the corpus can be written");
        println!("{} questions written", trace.answered.len());
        return;
    }
    let read = |path: &str| std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    assert!(read(&to_ask) == trace.asked, "the questions have changed: run this with --write, then have Lean answer them");
    let lean = read(&expected);
    let lean: Vec<&str> = lean.lines().collect();
    let differ: Vec<_> = trace.answered.iter().zip(&lean).enumerate().filter(|(_, (rust, lean))| rust != *lean).collect();
    for (at, (rust, lean)) in differ.iter().take(20) {
        println!("answer {}: here {rust}, in Lean {lean}: {}", at + 1, asked[*at].chars().take(200).collect::<String>());
    }
    println!("{} answers, {} of them different from Lean's", trace.answered.len(), differ.len());
    std::process::exit(i32::from(!differ.is_empty() || trace.answered.len() != lean.len()));
}
