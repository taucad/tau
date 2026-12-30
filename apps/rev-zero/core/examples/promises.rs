//! Compares the checker of claims with the one that is proved: the same questions, answered here and by Lean.
//!
//! `cargo run --release --example promises` asks made-up questions about made-up formulas, and fails when an answer differs
//! from `specs/geometry/corpus/promises.expected`, which `PromisesOracle.lean` gave. With `--write` it writes the questions
//! anew, after which `node tools/formal/src/cli.ts update apps/rev-zero` has Lean answer them.

// The checker's own sources, as the app has them.
#[allow(dead_code)]
#[path = "../src/claims/bounds.rs"]
mod bounds;
#[allow(dead_code)]
#[path = "../src/claims/form.rs"]
mod form;
#[allow(dead_code)]
#[path = "../src/claims/promise.rs"]
mod promise;
#[path = "../src/claims/slopes.rs"]
mod slopes;

use std::fmt::Write as _;

use bounds::{Bounds, Maybe, ONE};
use form::{Form, Id, Step, Tape};
use promise::{Cut, Goal, Kind, Model, Promise, Region, covers};

/// Numbers that look like chance and are the same every time.
struct Chance(u64);

impl Chance {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn below(&mut self, most: u64) -> u64 {
        self.next() % most
    }

    fn pick<T: Copy>(&mut self, from: &[T]) -> T {
        from[self.below(from.len() as u64) as usize]
    }

    fn between(&mut self, low: i64, high: i64) -> i64 {
        low + self.below((high - low + 1) as u64) as i64
    }
}

/// The questions, and the answers of the checker that the app has.
#[derive(Default)]
struct Trace {
    asked: String,
    answered: String,
}

/// Formulas in both forms: in the checker, and by their place in the trace.
#[derive(Default)]
struct Formulas {
    form: Form,
    ids: Vec<Id>,
}

impl Formulas {
    fn add(&mut self, trace: &mut Trace, line: &str, id: Id) -> usize {
        let _ = writeln!(trace.asked, "F {line}");
        self.ids.push(id);
        self.ids.len() - 1
    }

    fn axis(&mut self, trace: &mut Trace, axis: u32) -> usize {
        let id = self.form.put(Step::Axis(axis));
        self.add(trace, &format!("ax {axis}"), id)
    }

    /// `n / 2^d`, in lowest terms.
    fn number(&mut self, trace: &mut Trace, mut n: i64, mut d: u32) -> usize {
        while d > 0 && n % 2 == 0 {
            (n, d) = (n / 2, d - 1);
        }
        let id = self.form.number(n as f64 / f64::from(1_u32 << d));
        self.add(trace, &format!("c {n} {d}"), id)
    }

    fn step(&mut self, trace: &mut Trace, name: &str, of: &[usize]) -> usize {
        let f = &mut self.form;
        let at = |i: usize| self.ids[of[i]];
        let id = match name {
            "add" => f.put(Step::Add(at(0), at(1))),
            "sub" => f.put(Step::Sub(at(0), at(1))),
            "mul" => f.put(Step::Mul(at(0), at(1))),
            "div" => f.put(Step::Div(at(0), at(1))),
            "min" => f.put(Step::Min(at(0), at(1))),
            "max" => f.put(Step::Max(at(0), at(1))),
            "sqrt" => f.put(Step::Sqrt(at(0))),
            "sin" => f.put(Step::Sin(at(0))),
            "angle" => f.put(Step::Angle(at(0), at(1))),
            "exp" => f.put(Step::Exp(at(0))),
            "ln" => f.put(Step::Ln(at(0))),
            "floor" => f.put(Step::Floor(at(0))),
            "le" => f.put(Step::AtMost(at(0), at(1))),
            "pick" => f.put(Step::Pick(at(0), at(1), at(2))),
            "less" => f.less(at(0), at(1)),
            "more" => f.more(at(0), at(1)),
            "abs" => f.abs(at(0)),
            "up" => f.up(at(0)),
            "round" => f.round(at(0)),
            "rest" => f.rest(at(0), at(1)),
            "under" => f.under(at(0), at(1)),
            "same" => f.same(at(0), at(1)),
            "differ" => f.differ(at(0), at(1)),
            "both" => f.both(at(0), at(1)),
            "oneof" => f.one_of(at(0), at(1)),
            "sign" => f.sign(at(0)),
            "either" => f.either(at(0), at(1), at(2)),
            "cos" => f.cos(at(0)),
            "tan" => f.tan(at(0)),
            "asin" => f.asin(at(0)),
            "acos" => f.acos(at(0)),
            "atan" => f.atan(at(0)),
            "log" => f.log(at(0)),
            "anypower" => f.any_power(at(0), at(1)),
            _ => unreachable!("{name}"),
        };
        let of: Vec<String> = of.iter().map(ToString::to_string).collect();
        self.add(trace, &format!("{name} {}", of.join(" ")), id)
    }

    fn power(&mut self, trace: &mut Trace, a: usize, n: u32) -> usize {
        let id = self.form.power(self.ids[a], n);
        self.add(trace, &format!("power {a} {n}"), id)
    }

    /// √((a - u)² + (b - v)²) - r
    fn round(&mut self, trace: &mut Trace, a: usize, u: usize, b: usize, v: usize, r: usize) -> usize {
        let (x, y) = (self.step(trace, "less", &[a, u]), self.step(trace, "less", &[b, v]));
        let (x, y) = (self.step(trace, "mul", &[x, x]), self.step(trace, "mul", &[y, y]));
        let sum = self.step(trace, "add", &[x, y]);
        let away = self.step(trace, "sqrt", &[sum]);
        self.step(trace, "less", &[away, r])
    }
}

const ONE_ARGUMENT: [&str; 16] = [
    "sqrt", "sin", "exp", "ln", "floor", "abs", "up", "round", "sign", "cos", "tan", "asin", "acos", "atan", "log", "sin",
];
const TWO_ARGUMENTS: [&str; 20] = [
    "add", "sub", "mul", "div", "min", "max", "angle", "le", "less", "more", "rest", "under", "same", "differ", "both",
    "oneof", "anypower", "add", "sub", "max",
];

fn shown(bounds: Maybe) -> String {
    bounds.map_or_else(|| "none".to_owned(), |b| format!("{} {}", b.lo, b.hi))
}

/// The bounds of made-up formulas over made-up boxes, from points to hundreds of millimetres.
fn ranges(trace: &mut Trace, chance: &mut Chance) {
    let mut all = Formulas::default();
    let mut recent: Vec<usize> = (0..4).map(|axis| all.axis(trace, axis)).collect();
    for n in [0, 1, 2, -3, 90] {
        recent.push(all.number(trace, n, 0));
    }
    let (n, d) = (chance.between(-4000, 4000), chance.below(12) as u32);
    recent.push(all.number(trace, n, d));
    // Every step by itself on plain numbers, then on whatever has been made.
    for i in 0..90 {
        let from: Vec<usize> = if i < 45 { recent[..10].to_vec() } else { recent.clone() };
        let of = [(); 3].map(|()| chance.pick(&from));
        let made = match i {
            _ if i < 16 || (45..53).contains(&i) => all.step(trace, chance.pick(&ONE_ARGUMENT), &of[..1]),
            _ if i % 19 == 0 => all.step(trace, chance.pick(&["pick", "either"]), &of),
            // Sums of the same few parts, in which something cancels.
            // What was multiplied and is divided again.
            _ if i >= 70 && i % 5 == 0 => {
                let count = chance.between(2, 6);
                let (many, by) = (all.number(trace, count, 0), chance.pick(&[7, 7, 8, 9]));
                let times = all.step(trace, "mul", &[many, chance.pick(&recent[recent.len() - 12..])]);
                let more = all.step(trace, "add", &[times, chance.pick(&recent)]);
                let by = if by == 7 { all.number(trace, 2, 0) } else { many };
                let made = all.step(trace, "div", &[more, by]);
                all.step(trace, "sub", &[made, chance.pick(&recent[recent.len() - 12..])])
            }
            _ if i >= 70 => all.step(trace, chance.pick(&["add", "sub", "sub", "min", "max", "abs"]), &{
                let mut few = [0; 2].map(|_| chance.pick(&recent[recent.len() - 12..]));
                few[1] = if chance.below(3) == 0 { chance.pick(&recent[..4]) } else { few[1] };
                few
            }),
            _ if i % 17 == 0 => all.power(trace, of[0], 2 + i as u32 % 4),
            _ => all.step(trace, chance.pick(&TWO_ARGUMENTS), &of[..2]),
        };
        recent.push(made);
    }
    for formula in &recent[10..] {
        for _ in 0..2 {
            let widest = chance.pick(&[0_u32, 8, 30, 33, 35, 40]);
            let sides: Vec<Bounds> = (0..4)
                .map(|_| {
                    let most = chance.pick(&[3, 40, 400]) * ONE;
                    let lo = chance.between(-most, most);
                    Bounds { lo, hi: lo + chance.below(1 << widest) as i64 }
                })
                .collect();
            let id = all.ids[*formula];
            let (up, down) = (all.form.cancelled(id, true), all.form.cancelled(id, false));
            let tape = Tape::new(&all.form, &[id, up, down]);
            let mut bounds = Vec::new();
            tape.bounds(&sides, &mut bounds);
            let mut sloped = Vec::new();
            slopes::follow(&tape, &sides, &mut sloped);
            let sides: Vec<String> = sides.iter().map(|b| format!("{} {}", b.lo, b.hi)).collect();
            let _ = writeln!(trace.asked, "slope {formula} {}", sides.join(" "));
            let _ = match sloped[tape.roots[0]] {
                None => writeln!(trace.answered, "none"),
                Some(slopes::Sloped { range, slope: slopes::Slope { n: [x, y, z], rest } }) => {
                    writeln!(trace.answered, "{} | {x} {y} {z} | {}", shown(Some(range)), shown(Some(rest)))
                }
            };
            let _ = writeln!(trace.asked, "R {formula} {}", sides.join(" "));
            let answer: Vec<String> = tape.roots.iter().map(|root| shown(bounds[*root])).collect();
            let _ = writeln!(trace.answered, "{}", answer.join(" | "));
        }
    }
    trace.asked.push('\n');
}

/// Cuts the widest side, a few times.
struct Widest(u32);

fn widest(over: &[Bounds]) -> usize {
    (0..over.len()).rev().max_by_key(|axis| over[*axis].hi - over[*axis].lo).unwrap_or(0)
}

impl Cut for Widest {
    fn axis(&mut self, _: &Goal, over: &[Bounds], depth: u32) -> Option<usize> {
        (depth < self.0).then(|| widest(over))
    }
}

/// How [`Widest`] cuts a box, as the trace writes it.
fn tree(goal: &Goal, over: &[Bounds], depth: u32, out: &mut String) {
    if depth == 0 || goal.is_settled(over, &mut Vec::new()) {
        out.push('.');
        return;
    }
    let axis = widest(over);
    let middle = (over[axis].lo + over[axis].hi) >> 1;
    let _ = write!(out, "{axis}");
    for part in [Bounds { hi: middle, ..over[axis] }, Bounds { lo: middle, ..over[axis] }] {
        let mut half = over.to_vec();
        half[axis] = part;
        tree(goal, &half, depth - 1, out);
    }
}

/// A made-up block with a made-up hole, and claims about it that may be true or false.
fn promises(trace: &mut Trace, chance: &mut Chance) {
    let mut all = Formulas::default();
    let t = trace;
    let axes: Vec<usize> = (0..5).map(|axis| all.axis(t, axis)).collect();
    let sliders = [
        Bounds { lo: 0, hi: chance.between(0, 2) * ONE },
        Bounds { lo: ONE, hi: chance.between(2, 6) * (ONE / 2) },
    ];
    let half = |all: &mut Formulas, t: &mut Trace, chance: &mut Chance, low: i64, high: i64| {
        let number = all.number(t, chance.between(2 * low, 2 * high), 1);
        match chance.below(3) {
            0 => all.step(t, "more", &[number, axes[3]]),
            _ => number,
        }
    };
    let corners: Vec<usize> = (0..6).map(|i| half(&mut all, t, chance, if i % 2 == 0 { -8 } else { 6 }, if i % 2 == 0 { -5 } else { 9 })).collect();
    let hole = chance.pick(&[0_usize, 1, 2]);
    let [i, j] = [usize::from(hole == 0), if hole == 2 { 1 } else { 2 }];
    let (u, v) = (half(&mut all, t, chance, -2, 2), half(&mut all, t, chance, -2, 2));
    let away = all.round(t, axes[i], u, axes[j], v, axes[4]);
    let bore = all.step(t, "sub", &[axes[4], axes[4]]);
    let bore = all.step(t, "sub", &[bore, away]);
    let level = half(&mut all, t, chance, 2, 5);
    let top = all.step(t, "sub", &[axes[chance.below(3) as usize], level]);
    let field = all.step(t, "max", &[bore, top]);
    let model = Model { field: all.ids[field], bounds: [0, 2, 4].map(|k| [all.ids[corners[k]], all.ids[corners[k + 1]]]) };

    for _ in 0..12 {
        let (kind, name) = chance.pick(&[(Kind::Free, "free"), (Kind::Solid, "solid"), (Kind::Within, "within")]);
        let axis = if chance.below(4) != 0 { hole } else { chance.below(3) as usize };
        let (low, high) = match kind {
            Kind::Within => (-9, 10),
            Kind::Free => (-3, 4),
            Kind::Solid => chance.pick(&[(-3, 1), (-4, 0), (-3, 2)]),
        };
        let from = half(&mut all, t, chance, low - 1, low + 1);
        let to = half(&mut all, t, chance, high - 1, high + 1);
        let radius = if chance.below(3) != 0 { axes[4] } else { half(&mut all, t, chance, 1, high.max(2)) };
        let wall = all.number(t, chance.between(1, 6), 1);
        let outer = all.step(t, "more", &[radius, wall]);
        // As a person says it, half of what it is across.
        let [radius, outer] = [radius, outer].map(|radius| {
            let two = all.number(t, 2, 0);
            let across = all.step(t, "mul", &[two, radius]);
            if chance.below(2) == 0 { all.step(t, "div", &[across, two]) } else { radius }
        });
        let (region, asked) = match chance.below(4) {
            0 => {
                let sides = [from, to, from, to, from, to];
                let ids = sides.map(|side| all.ids[side]);
                let region = Region::Box([[ids[0], ids[1]], [ids[2], ids[3]], [ids[4], ids[5]]]);
                (region, format!("box,{}", sides.map(|s| s.to_string()).join(",")))
            }
            1 => {
                let ids = [u, v, radius, from, to].map(|n| all.ids[n]);
                let region =
                    Region::Rod { axis: axis as u32, center: [ids[0], ids[1]], radius: ids[2], from: ids[3], to: ids[4] };
                (region, format!("rod,{axis},{u},{v},{radius},{from},{to}"))
            }
            2 => {
                let ids = [u, v, outer, radius, from, to].map(|n| all.ids[n]);
                let region = Region::Tube {
                    axis: axis as u32,
                    center: [ids[0], ids[1]],
                    radius: ids[2],
                    hole: ids[3],
                    from: ids[4],
                    to: ids[5],
                };
                (region, format!("tube,{axis},{u},{v},{outer},{radius},{from},{to}"))
            }
            _ => {
                let ids = [u, v, from, radius].map(|n| all.ids[n]);
                let region = Region::Ball { center: [ids[0], ids[1], ids[2]], radius: ids[3] };
                (region, format!("ball,{u},{v},{from},{radius}"))
            }
        };
        let bounds: Vec<String> = corners.iter().map(ToString::to_string).collect();
        let slides = sliders.map(|s| format!("{},{}", s.lo, s.hi)).join(",");
        let question = format!("{name} {field} {} {asked} {slides}", bounds.join(","));

        let made = Promise::new(&mut all.form, kind, model, region, &sliders);
        let deep = chance.pick(&[2, 8, 11]);
        let mut trees = [".".to_owned(), ".".to_owned()];
        let holds = made.as_ref().is_some_and(|promise| {
            promise.holds(|way, goal, over| {
                let place = if promise.goals.len() == 1 { 1 } else { way };
                trees[place].clear();
                tree(goal, over, deep, &mut trees[place]);
                covers(goal, over, &mut Widest(deep))
            })
        });
        let _ = writeln!(t.asked, "P {question} {}", trees.join(" "));
        let _ = writeln!(t.answered, "{}", if holds { "yes" } else { "no" });
        for promise in made.iter().cycle().take(6 * usize::from(made.is_some())) {
            let mut point: Vec<i64> = (0..3).map(|_| chance.between((low - 1) * ONE, (high + 1) * ONE)).collect();
            point.extend(sliders.map(|s| chance.between(s.lo, s.hi + ONE / 32)));
            let is_broken = promise.is_broken_at(&point, &mut Vec::new());
            let point: Vec<String> = point.iter().map(ToString::to_string).collect();
            let _ = writeln!(t.asked, "B {question} {}", point.join(","));
            let _ = writeln!(t.answered, "{}", if is_broken { "yes" } else { "no" });
        }
    }
    t.asked.push('\n');
}

fn main() {
    let corpus = concat!(env!("CARGO_MANIFEST_DIR"), "/../specs/geometry/corpus");
    let mut trace = Trace::default();
    let mut chance = Chance(20_261_229);
    for _ in 0..18 {
        ranges(&mut trace, &mut chance);
    }
    for _ in 0..18 {
        promises(&mut trace, &mut chance);
    }
    let (asked, expected) = (format!("{corpus}/promises.trace"), format!("{corpus}/promises.expected"));
    if std::env::args().any(|word| word == "--write") {
        std::fs::create_dir_all(corpus).and_then(|()| std::fs::write(&asked, &trace.asked)).expect("the corpus can be written");
        println!("{} questions written", trace.answered.lines().count());
        return;
    }
    let read = |path: &str| std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    assert!(read(&asked) == trace.asked, "the questions have changed: run this with --write, then have Lean answer them");
    let lean = read(&expected);
    let differ: Vec<(usize, (&str, &str))> =
        trace.answered.lines().zip(lean.lines()).enumerate().filter(|(_, (rust, lean))| rust != lean).collect();
    for (at, (rust, lean)) in differ.iter().take(20) {
        println!("answer {}: here {rust}, in Lean {lean}", at + 1);
    }
    let (here, there) = (trace.answered.lines().count(), lean.lines().count());
    println!("{here} answers, {} of them different from Lean's", differ.len());
    let count = |word: &str| trace.answered.lines().filter(|line| *line == word).count();
    println!("{} times yes, {} times no", count("yes"), count("no"));
    std::process::exit(i32::from(!differ.is_empty() || here != there));
}
