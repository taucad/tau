//! Whether two models say the same. The numbers of frames, points and the like are only names, so each part is written out as
//! what it speaks of: where the frames are, what the path runs past, and so on. Then every part of the one has to be a part
//! of the other. What finds a solver's words in a model is held against the model by this, so it need not be trusted.

use super::curve::Curve;
use super::model::{Live, Model, STILL, Step};
use super::part::{Measure, Part, Prim, Shape, Signal};
use super::region::Region;

/// How far apart two numbers may be that are the same but for rounding.
const ROUNDING: f64 = 1e-9;

/// What a part says: the words, and the numbers in the order of the words.
#[derive(Clone, Debug, Default, PartialEq)]
struct Sentence {
    words: String,
    numbers: Vec<f64>,
}

impl Sentence {
    fn word(&mut self, word: &str) {
        self.words.push_str(word);
        self.words.push(' ');
    }

    fn count(&mut self, number: impl std::fmt::Display) {
        self.word(&number.to_string());
    }

    fn says(&self, other: &Self) -> bool {
        let near = |(one, other): (&f64, &f64)| one == other || (one - other).abs() <= ROUNDING * (1.0 + one.abs());
        self.words == other.words && self.numbers.len() == other.numbers.len() && self.numbers.iter().zip(&other.numbers).all(near)
    }
}

/// Gives every one of the first `count` things another of its own that is like it. The first that has none, if there is one.
pub fn unmatched(count: usize, others: usize, is_like: impl Fn(usize, usize) -> bool) -> Option<usize> {
    let mut is_taken = vec![false; others];
    (0..count).find(|one| {
        // They are nearly always in the same order.
        let all = (*one..others).chain(0..(*one).min(others));
        let own = all.into_iter().find(|other| !is_taken[*other] && is_like(*one, *other));
        own.is_none_or(|own| std::mem::replace(&mut is_taken[own], true))
    })
}

/// The place of the first part of `one` that `other` does not have, or how many `one` has if `other` has more.
pub fn differs(one: &Model, other: &Model) -> Option<usize> {
    let written = |model: &Model| model.parts.iter().map(|part| model.sentence(part)).collect::<Vec<_>>();
    let (ours, theirs) = (written(one), written(other));
    let missing = unmatched(ours.len(), theirs.len(), |i, j| ours[i].says(&theirs[j]));
    missing.or((theirs.len() > ours.len()).then_some(ours.len()))
}

type Vector = [f64; 3];

fn turned([w, x, y, z]: [f64; 4], v: Vector) -> Vector {
    let cross = |a: Vector, b: Vector| [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    let q = [x, y, z];
    let t = cross(q, v).map(|c| 2.0 * c);
    let more = cross(q, t);
    std::array::from_fn(|i| v[i] + w * t[i] + more[i])
}

impl Model {
    /// The loose frame that something stands still in, and where a point of it is there and how a direction of it points.
    fn seen(&self, mut frame: u32, mut at: Vector, mut ways: [Vector; 2]) -> (u32, Vector, [Vector; 2]) {
        loop {
            let own = &self.frames[frame as usize];
            if own.is_loose || frame == STILL {
                return (frame, at, ways);
            }
            let moved = turned(own.turn, at);
            at = std::array::from_fn(|i| moved[i] + own.at[i]);
            ways = ways.map(|way| turned(own.turn, way));
            frame = own.within;
        }
    }

    fn put(&self, to: &mut Sentence, frame: u32, at: Vector, ways: &[Vector]) {
        let mut both = [[0.0; 3]; 2];
        both[..ways.len()].copy_from_slice(ways);
        let (frame, at, seen) = self.seen(frame, at, both);
        to.count(frame);
        to.numbers.extend(at);
        seen[..ways.len()].iter().for_each(|way| to.numbers.extend(way));
    }

    fn point(&self, to: &mut Sentence, point: u32) {
        let point = &self.points[point as usize];
        self.put(to, point.frame, point.at, &[]);
    }

    fn path(&self, to: &mut Sentence, path: u32) {
        for step in &self.paths[path as usize] {
            match step {
                Step::Through { point, grip } => {
                    to.word("through");
                    self.point(to, *point);
                    to.numbers.push(*grip);
                }
                Step::Round { region, side, grip } => {
                    to.word("round");
                    let placed = &self.regions[*region as usize];
                    let ways = [[1.0, 0.0, 0.0], [0.0, 0.0, 1.0]].map(|way| turned(placed.turn, way));
                    self.put(to, placed.frame, placed.at, &ways);
                    say_region(to, &placed.region);
                    if let Some(side) = side {
                        to.word("beside");
                        self.point(to, *side);
                    }
                    to.numbers.push(*grip);
                }
            }
        }
    }

    fn prim(&self, to: &mut Sentence, prim: Prim, is_named: bool) {
        match prim {
            // A number that is kept is known by what it is kept beside.
            Prim::Own(own) => {
                to.word("own");
                let is_beside = |measure: &&Measure| measure.0.len() > 1 && measure.0.iter().any(|term| term.of == prim);
                let beside = self.parts.iter().flat_map(|part| &part.measures).find(is_beside);
                match beside {
                    Some(beside) if !is_named => beside.0.iter().for_each(|term| {
                        to.numbers.push(term.times);
                        self.prim(to, term.of, true);
                        if let Prim::Own(other) = term.of {
                            to.word(if other == own { "itself" } else { "another" });
                        }
                    }),
                    _ => to.word(&format!("{:?}", self.owns.get(own as usize))),
                }
            }
            // What is alike when both turn about X together is said without that turn.
            Prim::Apart { a, b, way } => {
                to.word("apart");
                to.count(way);
                [a, b].into_iter().for_each(|frame| self.put(to, frame, [0.0; 3], &[[1.0, 0.0, 0.0]]));
            }
            Prim::Lean { a, b } => {
                to.word("lean");
                [a, b].into_iter().for_each(|frame| self.put(to, frame, [0.0; 3], &[[1.0, 0.0, 0.0]]));
            }
            Prim::Place { frame, point, way } => {
                to.word("place");
                to.count(way);
                self.put(to, frame, [0.0; 3], &[[1.0, 0.0, 0.0], [0.0, 0.0, 1.0]]);
                self.point(to, point);
            }
            Prim::Distance { p, q } => {
                to.word("distance");
                [p, q].into_iter().for_each(|point| self.point(to, point));
            }
            Prim::Along(path) => {
                to.word("along");
                self.path(to, path);
            }
            Prim::Wraps { path, region } => {
                to.word("wraps");
                to.count(region);
                self.path(to, path);
            }
            Prim::Gap { .. } | Prim::Slip { .. } | Prim::Slope { .. } | Prim::Level { .. } => to.word(&format!("{prim:?}")),
        }
    }

    fn measure(&self, to: &mut Sentence, measure: &Measure) {
        to.word("measure");
        for term in &measure.0 {
            to.word(&format!("{:?}", term.counts));
            to.numbers.push(term.times);
            self.prim(to, term.of, false);
        }
        // Where a turn starts from is told, because it may have gone round before.
        if let Some((_, start)) = self.first.values.iter().find(|(of, _)| of == measure) {
            to.word("from");
            to.numbers.push(*start);
        }
    }

    fn signal(&self, to: &mut Sentence, signal: &Signal) {
        match signal {
            Signal::Steady(number) => {
                to.word("steady");
                to.numbers.push(*number);
            }
            Signal::Clock(curve) => {
                to.word("clock");
                say_curve(to, curve);
            }
            Signal::Live(live) => match &self.lives[*live as usize] {
                Live::Given => {
                    to.word("given");
                    to.count(live);
                }
                Live::AtRest(measure) => {
                    to.word("at-rest");
                    self.measure(to, measure);
                }
            },
            Signal::Value(measure) => {
                to.word("value");
                self.measure(to, measure);
            }
            Signal::Rate(measure) => {
                to.word("rate");
                self.measure(to, measure);
            }
            Signal::Effort { part, component } => {
                to.word("effort");
                to.count(component);
                if let Some(part) = self.parts.iter().find(|other| other.id == *part) {
                    part.measures.iter().for_each(|measure| self.measure(to, measure));
                }
            }
            Signal::Plus(two) | Signal::Times(two) => {
                to.word(if matches!(signal, Signal::Plus(_)) { "plus" } else { "times" });
                two.iter().for_each(|one| self.signal(to, one));
            }
            Signal::Curve(curve, of) => {
                to.word("curve");
                say_curve(to, curve);
                self.signal(to, of);
            }
        }
    }

    fn sentence(&self, part: &Part) -> Sentence {
        let mut to = Sentence::default();
        part.measures.iter().for_each(|measure| self.measure(&mut to, measure));
        to.word("so");
        let maybe = |to: &mut Sentence, number: Option<f64>| match number {
            Some(number) => to.numbers.push(number),
            None => to.word("open"),
        };
        match &part.shape {
            Shape::Responds { by, rest, resist, within } => {
                to.word("responds");
                self.signal(&mut to, by);
                say_curve(&mut to, rest);
                say_curve(&mut to, resist);
                maybe(&mut to, *within);
            }
            Shape::Carries(much) => {
                to.word("carries");
                to.numbers.push(*much);
            }
            Shape::Rubs(most) => {
                to.word("rubs");
                self.signal(&mut to, most);
            }
            Shape::Bounds { lo, hi } => {
                to.word("bounds");
                maybe(&mut to, *lo);
                maybe(&mut to, *hi);
            }
            Shape::Passes(all) => {
                to.word("passes");
                all.iter().for_each(|one| self.signal(&mut to, one));
            }
            Shape::Gives(all) => {
                to.word("gives");
                all.iter().for_each(|one| self.signal(&mut to, one));
            }
            Shape::Sets(all) => {
                to.word("sets");
                all.iter().flatten().for_each(|one| self.signal(&mut to, one));
            }
        }
        [part.most, part.back, part.begins, part.ends].into_iter().for_each(|number| maybe(&mut to, number));
        // Those that let go together: how many, and how they bear.
        if let Some(group) = part.group {
            to.word("with");
            let bears = self.parts.iter().filter(|other| other.group == Some(group)).map(|other| other.most.unwrap_or(f64::INFINITY));
            let mut bears: Vec<f64> = bears.collect();
            bears.sort_by(f64::total_cmp);
            to.count(bears.len());
            to.numbers.extend(bears);
        }
        to
    }
}

fn say_curve(to: &mut Sentence, curve: &Curve) {
    match curve {
        Curve::Pieces { start, value, slope, knots } => {
            to.word("pieces");
            to.count(knots.len());
            to.numbers.extend([*start, *value, *slope]);
            knots.iter().for_each(|knot| to.numbers.extend([knot.at, knot.value].iter().chain(&knot.more).copied()));
        }
        Curve::Grows { size, over } => {
            to.word("grows");
            to.numbers.extend([*size, *over]);
        }
        Curve::Levels { size, over } => {
            to.word("levels");
            to.numbers.extend([*size, *over]);
        }
        Curve::Waves { size, turn, from } => {
            to.word("waves");
            to.numbers.extend([*size, *turn, *from]);
        }
    }
}

fn say_region(to: &mut Sentence, region: &Region) {
    match region {
        Region::Point => to.word("point"),
        Region::Half => to.word("half"),
        Region::Cells { dim, store } => {
            to.word("cells");
            to.count(dim);
            to.count(store);
        }
        Region::Bounded(store) => {
            to.word("bounded");
            to.count(store);
        }
        Region::Stretch { way, half, of } => {
            to.word("stretch");
            to.count(way);
            to.numbers.push(*half);
            say_region(to, of);
        }
        Region::Round { flat, radius, of } => {
            to.word(if *flat { "flat" } else { "round" });
            to.numbers.push(*radius);
            say_region(to, of);
        }
        Region::Image { by, of } => {
            to.word("image");
            to.numbers.extend(by);
            say_region(to, of);
        }
    }
}
