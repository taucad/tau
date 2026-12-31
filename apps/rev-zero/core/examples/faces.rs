//! Compares the check of triangles and their sides against exact faces and edges with the one that is proved: the same questions, answered here and by Lean.
//!
//! `cargo run --release --example faces` asks made-up questions about made-up faces, and fails when an answer differs from
//! `specs/geometry/corpus/faces.expected`, which `PromisesOracle.lean` gave. With `--write` it writes the questions anew, after
//! which `node tools/formal/src/cli.ts update apps/rev-zero` has Lean answer them.

// The check's own source, as the app has it.
#[allow(dead_code, reason = "the sum over a whole model is for the core")]
#[path = "../src/faces/around.rs"]
mod around;
#[path = "../src/faces/edge.rs"]
mod edge;
#[allow(dead_code)]
#[path = "../src/faces/find.rs"]
mod find;
#[path = "../src/faces/near.rs"]
mod near;

use around::Around;
use edge::{PARTS, Pin};
use find::Surface;
use near::{Exact, FAR, P, SHARES, Shown, Stray, TURN, WIDE};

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

    fn one_in(&mut self, times: u64) -> bool {
        self.below(times) == 0
    }

    fn between(&mut self, low: f64, high: f64) -> f64 {
        low + (high - low) * self.below(1 << 30) as f64 / f64::from(1 << 30)
    }

    fn way(&mut self) -> [f64; 3] {
        if self.one_in(4) {
            let mut way = [0.0; 3];
            way[self.below(3) as usize] = if self.one_in(2) { 1.0 } else { -1.0 };
            return way;
        }
        loop {
            let way = [0; 3].map(|_| self.between(-1.0, 1.0));
            let long = dot(way, way).sqrt();
            if (0.1..=1.0).contains(&long) {
                return way.map(|side| side / long);
            }
        }
    }
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn listed<T: ToString>(numbers: &[T]) -> String {
    numbers.iter().map(ToString::to_string).collect::<Vec<_>>().join(",")
}

fn written(face: &Exact) -> String {
    match *face {
        Exact::Plane { c, n } => format!("plane,{},{}", listed(&c), listed(&n)),
        Exact::Cylinder { c, n, r } => format!("cylinder,{},{},{r}", listed(&c), listed(&n)),
        Exact::Cone { c, n, r, t, w } => format!("cone,{},{},{r},{t},{w}", listed(&c), listed(&n)),
        Exact::Ball { c, r } => format!("ball,{},{r}", listed(&c)),
        Exact::Torus { c, n, ring, tube } => format!("torus,{},{},{ring},{tube}", listed(&c), listed(&n)),
    }
}

#[derive(Default)]
struct Trace {
    asked: String,
    answered: Vec<&'static str>,
}

impl Trace {
    fn ask(&mut self, question: &str, is_so: bool) {
        self.asked.push_str(question);
        self.asked.push('\n');
        self.answered.push(if is_so { "yes" } else { "no" });
    }

    fn near(&mut self, face: &Exact, e: i64, shown: &Shown, corners: [P; 3]) {
        let Shown { look, k, l, turn: [g, h], wide } = shown;
        let look = format!("{},{},{},{}", listed(&look.g), look.w, listed(&look.lo), listed(&look.hi));
        let question = format!("K {} {e} {} {look} {k},{l},{g},{h},{wide}", written(face), listed(corners.as_flattened()));
        self.ask(&question, face.is_near(e, shown, corners));
    }

    fn far(&mut self, face: &Exact, e: i64, place: &Stray, corners: [P; 3]) {
        let Stray { shares, k, l, lo, hi, gap } = place;
        let question = format!("J {} {e} {} {},{k},{l},{lo},{hi},{gap}", written(face), listed(corners.as_flattened()), listed(shares));
        self.ask(&question, face.is_far(e, place, corners));
    }
}

/// The ends of a side and the control points of an edge from one to the other, some of which are in one line. Then the numbers that
/// show how far off it is, and others beside those.
fn side(trace: &mut Trace, chance: &mut Chance) {
    let size = [4, 60, 40_000, FAR as u64 - 1][chance.below(4) as usize];
    let any = |chance: &mut Chance| -> P { [0; 3].map(|_| chance.below(2 * size + 1) as i64 - size as i64) };
    let (a, b) = (any(chance), any(chance));
    let bow = if chance.one_in(4) { 0 } else { size / 4 + 1 };
    let count = chance.below(6) as i64 + 1;
    let controls: Vec<P> = (0..=count)
        .map(|place| {
            std::array::from_fn(|axis| {
                let straight = a[axis] + (b[axis] - a[axis]) / count * place;
                (straight + chance.below(2 * bow + 1) as i64 - bow as i64).clamp(-FAR, FAR)
            })
        })
        .collect();
    let Some((e, pins)) = find::side(a, b, &controls) else { return };
    let ask = |trace: &mut Trace, e: i64, a: P, b: P, pins: &[Pin]| {
        let listed_pins = pins.iter().map(|([x, y, z], share)| format!("{x},{y},{z},{share}")).collect::<Vec<_>>().join(",");
        trace.ask(&format!("E {e} {},{} {listed_pins}", listed(&a), listed(&b)), edge::is_near(e, a, b, pins));
    };
    ask(trace, e, a, b, &pins);
    ask(trace, e - 1, a, b, &pins);
    ask(trace, if chance.one_in(2) { FAR } else { FAR + 1 }, a, b, &pins);
    for _ in 0..3 {
        let (mut ends, mut pins) = ([a, b], pins.clone());
        let (place, axis) = (chance.below(pins.len() as u64) as usize, chance.below(3) as usize);
        match chance.below(4) {
            0 => move_whole(&mut ends[place % 2][axis], FAR, chance),
            1 => move_whole(&mut pins[place].0[axis], FAR, chance),
            2 => move_whole(&mut pins[place].1, PARTS, chance),
            _ => pins[place].1 = chance.below(PARTS as u64 + 1) as i64,
        }
        ask(trace, if chance.one_in(2) { e } else { FAR }, ends[0], ends[1], &pins);
    }
}

/// A triangle and how much space lies near it, at the edge of what is enough.
fn round(trace: &mut Trace, chance: &mut Chance) {
    let (size, off) = ([6, 5_000, 1 << 24, 1 << 31][chance.below(4) as usize], [3, 40, 9_000, 1 << 20][chance.below(4) as usize]);
    let first = [0; 3].map(|_| chance.below(2 * size + 1) as i64 - size as i64);
    let near = [2, size / 8 + 1, size.min(1 << 28)][chance.below(3) as usize];
    let corners = [0; 3].map(|_| first.map(|side| (side + chance.below(2 * near + 1) as i64 - near as i64).clamp(-(1 << 31), 1 << 31)));
    let e = chance.below(off + 1) as i64;
    let Some((most, shown)) = find::around(e, corners) else { return };
    let ask = |trace: &mut Trace, e: i64, most: i128, shown: Around, corners: [P; 3]| {
        let Around { low, high, sides } = shown;
        let question = format!("U {e} {most} {} {low},{high},{}", listed(corners.as_flattened()), listed(&sides));
        trace.ask(&question, around::is_enough(e, most, &shown, corners));
    };
    ask(trace, e, most, shown, corners);
    ask(trace, e, most - 1, shown, corners);
    // As large as may be, and one more.
    let largest = (1 << 126) / shown.low;
    ask(trace, e, largest + i128::from(chance.one_in(2)), shown, corners);
    // A line has no space near it that this can tell, and beyond the last place nothing is looked at.
    ask(trace, 0, most, Around { low: 0, ..shown }, corners);
    let mut far = corners;
    far[chance.below(3) as usize][chance.below(3) as usize] = (1 << 31) + 1;
    if let Some((most, shown)) = find::around(e, far.map(|corner| corner.map(|side| side.min(1 << 31)))) {
        ask(trace, e, most * 2, Around { sides: shown.sides.map(|side| side + 2), high: shown.high + (1 << 40), ..shown }, far);
    }
    for _ in 0..4 {
        let (mut e, mut shown, mut corners, i) = (e, shown, corners, chance.below(3) as usize);
        let axis = chance.below(3) as usize;
        match chance.below(5) {
            0 => shown.low = moved(shown.low, 1 << 61, chance),
            1 => shown.high = moved(shown.high, 1 << 61, chance),
            2 => move_whole(&mut shown.sides[i], 1 << 30, chance),
            3 => move_whole(&mut corners[i][axis], 1 << 31, chance),
            _ => move_whole(&mut e, 1 << 20, chance),
        }
        let most = if chance.one_in(2) { most } else { (1 << 126) / shown.low.max(1) };
        ask(trace, e, most, shown, corners);
    }
}

/// A surface, and three points near one another on it, a little off it. In millimetres.
fn made(chance: &mut Chance) -> (Surface, [[f64; 3]; 3]) {
    let size = [0.01, 1.0, 40.0, 900.0][chance.below(4) as usize];
    let at = [0; 3].map(|_| chance.between(-size, size));
    let along = chance.way();
    let radius = chance.between(0.05, 1.0) * size;
    let kind = chance.below(5);
    let growth = chance.between(-2.0, 2.0);
    // Now and then a tube that is wider than its ring.
    let widest = if chance.one_in(6) { 1.5 } else { 0.9 };
    let tube = radius * chance.between(0.1, widest);
    let surface = match kind {
        0 => Surface::Plane { at, along },
        1 => Surface::Cylinder { at, along, radius },
        2 => Surface::Cone { at, along, radius, growth },
        3 => Surface::Ball { at, radius },
        _ => Surface::Torus { at, along, ring: radius, tube },
    };
    // Two ways across the axis.
    let aside = cross(along, if along[0].abs() < 0.5 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] });
    let aside = aside.map(|side| side / dot(aside, aside).sqrt());
    let other = cross(along, aside);
    let (turn, tilt, rise) = (chance.between(0.0, 6.3), chance.between(-1.5, 4.6), chance.between(-0.5, 0.5));
    let wide = [0.01, 0.2, 0.6][chance.below(3) as usize];
    let loose = if chance.one_in(3) { 0.0 } else { size * 0.002 };
    let points = [0; 3].map(|_| {
        let (turn, tilt) = (turn + chance.between(-wide, wide), tilt + chance.between(-wide, wide));
        let up = (rise + chance.between(-wide, wide)) * size;
        let (out, up) = match kind {
            0 => (up, 0.0),
            1 => (radius, up),
            2 => (radius + growth * up, up),
            3 => (radius * tilt.cos(), radius * tilt.sin()),
            _ => (radius + tube * tilt.cos(), tube * tilt.sin()),
        };
        std::array::from_fn(|i| at[i] + out * (turn.cos() * aside[i] + turn.sin() * other[i]) + up * along[i] + chance.between(-loose, loose))
    });
    (surface, points)
}

/// Where a number may be moved to: just beside it, or to the end of what fits and one beyond.
fn moved(number: i128, most: i128, chance: &mut Chance) -> i128 {
    match chance.below(8) {
        0 => most,
        1 => most + 1,
        2 => -most,
        3 => -most - 1,
        4 => -number,
        5 | 6 => number - 1,
        _ => number + 1,
    }
}

fn move_whole(number: &mut i64, most: i64, chance: &mut Chance) {
    *number = moved((*number).into(), most.into(), chance) as i64;
}

/// One number of the face a little different.
fn other(mut face: Exact, chance: &mut Chance) -> Exact {
    let axis = chance.below(3) as usize;
    let which = chance.below(4);
    match &mut face {
        Exact::Plane { n, .. } => move_whole(&mut n[axis], TURN, chance),
        Exact::Cylinder { n, .. } | Exact::Cone { n, .. } | Exact::Torus { n, .. } if which == 0 => move_whole(&mut n[axis], TURN, chance),
        Exact::Cone { t, .. } if which == 1 => move_whole(t, TURN, chance),
        Exact::Cone { w, .. } if which == 2 => move_whole(w, TURN, chance),
        Exact::Torus { ring, .. } if which == 1 => *ring = moved(*ring, WIDE, chance),
        Exact::Cylinder { r, .. } | Exact::Cone { r, .. } | Exact::Ball { r, .. } | Exact::Torus { tube: r, .. } => *r = moved(*r, WIDE, chance),
    }
    face
}

fn ask(trace: &mut Trace, chance: &mut Chance) {
    let (surface, points) = made(chance);
    let middle = std::array::from_fn(|axis| points.iter().map(|point| point[axis]).sum::<f64>() / 3.0);
    let Some(face) = surface.face(middle) else { return };
    let Some(corners) = points.iter().map(|point| find::ticks(*point)).collect::<Option<Vec<P>>>() else { return };
    let corners = [corners[0], corners[1], corners[2]];
    if let Some((e, shown)) = find::near(&face, corners) {
        // At the edge of what this shows, and one tick less.
        trace.near(&face, e, &shown, corners);
        trace.near(&face, e - 1, &shown, corners);
        trace.near(&face, if chance.one_in(2) { FAR } else { FAR + 1 }, &shown, corners);
        for _ in 0..3 {
            let (mut shown, i) = (shown, chance.below(3) as usize);
            match chance.below(8) {
                0 => move_whole(&mut shown.k, 2 * TURN, chance),
                1 => move_whole(&mut shown.l, 2 * TURN, chance),
                2 => move_whole(&mut shown.wide, 2 * TURN, chance),
                3 => move_whole(&mut shown.turn[i % 2], TURN, chance),
                4 => move_whole(&mut shown.look.g[i], TURN, chance),
                5 => move_whole(&mut shown.look.w, 2 * TURN, chance),
                6 => shown.look.lo[i] = moved(shown.look.lo[i], WIDE, chance),
                _ => shown.look.hi[i] = moved(shown.look.hi[i], WIDE, chance),
            }
            trace.near(&face, e, &shown, corners);
        }
        trace.near(&other(face, chance), e, &shown, corners);
        let mut corners = corners;
        let (i, axis) = (chance.below(3) as usize, chance.below(3) as usize);
        corners[i][axis] = face.place()[axis] + moved((corners[i][axis] - face.place()[axis]).into(), FAR.into(), chance) as i64;
        trace.near(&face, if chance.one_in(2) { e } else { FAR }, &shown, corners);
    }
    if let Some((e, place)) = find::far(&face, corners) {
        trace.far(&face, e, &place, corners);
        trace.far(&face, e + 1, &place, corners);
        for _ in 0..3 {
            let (mut place, i) = (place, chance.below(3) as usize);
            match chance.below(6) {
                0 => move_whole(&mut place.k, 2 * TURN, chance),
                1 => move_whole(&mut place.l, 2 * TURN, chance),
                2 => place.lo = moved(place.lo, WIDE, chance),
                3 => place.hi = moved(place.hi, WIDE, chance),
                4 => place.gap = moved(place.gap, WIDE, chance),
                _ => move_whole(&mut place.shares[i], SHARES, chance),
            }
            trace.far(&face, e, &place, corners);
        }
        trace.far(&other(face, chance), e, &place, corners);
        trace.far(&face, -1, &place, corners);
    }
}

fn root(square: i128) -> i128 {
    (0..).take_while(|root| root * root <= square).last().unwrap_or(0)
}

/// The length of a direction or a place, from below and from above, and now and then one off.
fn long(square: i128, chance: &mut Chance) -> [i128; 2] {
    let low = root(square);
    let by = if chance.one_in(12) { 1 } else { 0 };
    [low + by, low + i128::from(low * low < square) - by]
}

/// Faces, places and directions of a few ticks, where much is just as large as it may be and some things are nothing.
fn few(trace: &mut Trace, chance: &mut Chance) {
    let below = |most: i64, chance: &mut Chance| chance.below(most as u64 + 1) as i64;
    let ways: [P; 8] = [[0, 0, 1], [0, 0, 2], [0, 3, 4], [1, 0, 0], [2, 1, 2], [0, 0, -1], [1, 1, 0], [0; 3]];
    let way = |chance: &mut Chance| ways[if chance.one_in(30) { 7 } else { chance.below(7) as usize }];
    let n = way(chance);
    let c = [0; 3];
    let size = |chance: &mut Chance| if chance.one_in(15) { -1 } else { i128::from(below(9, chance)) };
    let [t, w] = [[3, 4], [-4, 3], [0, 1], [1, 0], [1, 1], [0, 0], [3, -4]][chance.below(7) as usize];
    let ring = size(chance);
    let face = match chance.below(5) {
        0 => Exact::Plane { c, n },
        1 => Exact::Cylinder { c, n, r: size(chance) },
        2 => Exact::Cone { c, n, r: size(chance), t, w },
        3 => Exact::Ball { c, r: size(chance) },
        _ => Exact::Torus { c, n, ring, tube: if chance.one_in(3) { ring } else { size(chance) } },
    };
    let n = if matches!(face, Exact::Ball { .. }) { [0; 3] } else { n };
    // Often all three in one place, which leaves nothing to chance.
    let first = [0; 3].map(|_| below(6, chance) - 3);
    let is_one = chance.one_in(2);
    let corners = [0; 3].map(|_| if is_one { first } else { first.map(|side| side + below(2, chance) - 1) });
    let seen = |place: P| if matches!(face, Exact::Ball { .. }) { place.map(i128::from) } else { near::cross(place, n) };

    let g = if chance.one_in(2) { seen(first).map(|side| side as i64) } else { way(chance) };
    let turn = [[3, 4], [-3, 4], [0, 1], [0, -1], [1, 0], [-1, 0], [0, 0], [4, -3]][chance.below(8) as usize];
    let [k, over] = long(near::mul(n, n), chance).map(|long| long as i64);
    let [l, beyond] = long((t * t + w * w).into(), chance).map(|long| long as i64);
    let w = long(near::mul(g, g), chance)[1].max(i128::from(!chance.one_in(20)));
    let look = near::Look {
        g,
        w: w as i64,
        lo: corners.map(|corner| near::reach(g, seen(corner)).div_euclid(w.max(1))),
        hi: corners.map(|corner| long(near::square(seen(corner)), chance)[1]),
    };
    let wide = long((turn[0] * turn[0] + turn[1] * turn[1]).into(), chance)[1] as i64;
    let shown = Shown { look, k, l, turn, wide };
    let edge = (0..30).find(|e| face.is_near(*e, &shown, corners)).unwrap_or_else(|| below(20, chance));
    trace.near(&face, edge, &shown, corners);
    trace.near(&face, edge - 1, &shown, corners);

    let mut place = Stray { shares: [0; 3].map(|_| below(2, chance)), k: over, l: beyond, ..Stray::default() };
    let sum = i128::from(place.shares.iter().sum::<i64>());
    let Some(at) = place.place(corners, c) else { return };
    [place.lo, place.hi] = long(near::square(seen(at)), chance);
    place.gap = (place.lo - sum * ring).max(sum * ring - place.hi).max(0) - i128::from(chance.one_in(12));
    let edge = (0..30).rev().find(|e| face.is_far(*e, &place, corners)).unwrap_or(0);
    trace.far(&face, edge, &place, corners);
    trace.far(&face, edge + 1, &place, corners);
}

/// The largest sizes that fit, and one tick more. Everything is in one place, as far off as it may be.
fn largest(trace: &mut Trace) {
    let (c, n) = ([0; 3], [TURN; 3]);
    let long = 1_859_775_393; // The length of `n`, from below.
    let at = [FAR, -FAR, 0];
    let look = near::Look { g: [-TURN / 2, -TURN / 2, TURN], w: 1_315_059_793, lo: [2_823_000_000_000_000_000; 3], hi: [2_825_000_000_000_000_000; 3] };
    let shown = Shown { look, k: long, ..Shown::default() };
    for more in [0, 1] {
        trace.near(&Exact::Cylinder { c, n, r: WIDE + more }, FAR, &shown, [at; 3]);
    }
    let place = Stray { shares: [SHARES, 0, 0], k: 1, hi: 1, ..Stray::default() };
    for (r, e) in [(WIDE / 8, 1), (WIDE / 8 + 1, 1), (WIDE / 8, FAR), (WIDE / 8, FAR + 1)] {
        trace.far(&Exact::Ball { c, r }, e, &place, [c; 3]);
    }
    for more in [0, 1] {
        trace.far(&Exact::Plane { c, n: [0, 0, 1] }, 1, &place, [[0, 0, FAR / 24 + more]; 3]);
    }
}

fn main() {
    let corpus = concat!(env!("CARGO_MANIFEST_DIR"), "/../specs/geometry/corpus");
    let (mut trace, mut chance) = (Trace::default(), Chance(20_261_231));
    for _ in 0..300 {
        ask(&mut trace, &mut chance);
    }
    for _ in 0..4_000 {
        few(&mut trace, &mut chance);
    }
    largest(&mut trace);
    for _ in 0..600 {
        side(&mut trace, &mut chance);
    }
    for _ in 0..500 {
        round(&mut trace, &mut chance);
    }
    let (asked, expected) = (format!("{corpus}/faces.trace"), format!("{corpus}/faces.expected"));
    if std::env::args().any(|word| word == "--write") {
        std::fs::write(&asked, &trace.asked).expect("the corpus can be written");
        println!("{} questions written", trace.answered.len());
        return;
    }
    let read = |path: &str| std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    assert!(read(&asked) == trace.asked, "the questions have changed: run this with --write, then have Lean answer them");
    let lean = read(&expected);
    let lean: Vec<&str> = lean.lines().collect();
    let asked: Vec<&str> = trace.asked.lines().collect();
    let differ: Vec<_> = trace.answered.iter().zip(&lean).enumerate().filter(|(_, (rust, lean))| rust != lean).collect();
    for (at, (rust, lean)) in differ.iter().take(20) {
        println!("answer {}: here {rust}, in Lean {lean}: {}", at + 1, asked[*at]);
    }
    println!("{} answers, {} of them different from Lean's", trace.answered.len(), differ.len());
    for kind in ["K plane", "K cylinder", "K cone", "K ball", "K torus", "J plane", "J cylinder", "J cone", "J ball", "J torus", "E ", "U "] {
        let of = |answer: &str| asked.iter().zip(&trace.answered).filter(|(line, given)| line.starts_with(kind) && **given == answer).count();
        println!("{kind}: {} times yes, {} times no", of("yes"), of("no"));
    }
    assert!(differ.is_empty() && trace.answered.len() == lean.len(), "the check and Lean do not agree");
}
